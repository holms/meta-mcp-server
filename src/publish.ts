import { MetaApiClient } from "./services/api.js";

/**
 * Shared Instagram/Facebook publish flows. Used by both the interactive MCP
 * tools and the persistent content scheduler so the Graph API call sequences
 * live in exactly one place.
 */

export interface PublishHooks {
  /** Called with each container/media ID as soon as Meta returns it. */
  onContainer?: (containerId: string) => void;
  /** Called with the resolved status each time a container poll finishes. */
  onStatus?: (containerId: string, status: string) => void;
  /** Called immediately before the final publish call (media_publish or the
   *  stories edge). After this point a failure is ambiguous — the content may
   *  already exist on Meta's side. */
  onPublishAttempt?: () => void;
}

/** Container was created but Meta never reported FINISHED. */
export class ContainerNotReadyError extends Error {
  constructor(
    public readonly containerId: string,
    public readonly status: string
  ) {
    super(`Instagram container ${containerId} is ${status}, not FINISHED`);
    this.name = "ContainerNotReadyError";
  }
}

/** Carousel item containers that did not reach FINISHED. */
export class CarouselItemsNotReadyError extends Error {
  constructor(public readonly failed: Array<{ id: string; status: string }>) {
    super(
      `Item container(s) ${failed.map((c) => `\`${c.id}\` (${c.status})`).join(", ")} did not finish processing. Cannot assemble carousel until all items are FINISHED.`
    );
    this.name = "CarouselItemsNotReadyError";
  }
}

export interface InstagramPublishResult {
  media_id: string;
  container_ids: string[];
}

export interface InstagramPhotoArgs {
  ig_account_id: string;
  image_url: string;
  caption?: string;
  alt_text?: string;
  location_id?: string;
}

export interface InstagramReelArgs {
  ig_account_id: string;
  video_url: string;
  caption?: string;
  share_to_feed?: boolean;
}

export interface InstagramStoryArgs {
  ig_account_id: string;
  media_url: string;
  media_type: "IMAGE" | "VIDEO";
}

export interface InstagramCarouselArgs {
  ig_account_id: string;
  items: Array<{ url: string; type: "IMAGE" | "VIDEO" }>;
  caption?: string;
}

export interface FacebookStoryArgs {
  page_id: string;
  media_url: string;
  media_type: "photo" | "video";
}

export interface FacebookStoryResult {
  media_id: string;
  story_id?: string;
  result: { id?: string; post_id?: string; success?: boolean } & Record<string, unknown>;
}

async function createContainer(
  client: MetaApiClient,
  igAccountId: string,
  fields: Record<string, unknown>,
  hooks?: PublishHooks
): Promise<string> {
  const container = await client.post<{ id: string }>(`/${igAccountId}/media`, fields);
  if (!container.id) throw new Error("Meta did not return a container ID");
  hooks?.onContainer?.(container.id);
  return container.id;
}

async function publishContainer(
  client: MetaApiClient,
  igAccountId: string,
  containerId: string,
  hooks?: PublishHooks
): Promise<string> {
  hooks?.onPublishAttempt?.();
  const result = await client.post<{ id: string }>(`/${igAccountId}/media_publish`, {
    creation_id: containerId,
  });
  if (!result.id) throw new Error("Meta publish returned no media ID; reconcile before retrying");
  return result.id;
}

async function waitFinished(
  client: MetaApiClient,
  containerId: string,
  hooks?: PublishHooks
): Promise<string> {
  const status = await client.pollContainerStatus(containerId, "instagram");
  hooks?.onStatus?.(containerId, status);
  return status;
}

export async function publishInstagramPhoto(
  client: MetaApiClient,
  args: InstagramPhotoArgs,
  hooks?: PublishHooks
): Promise<InstagramPublishResult> {
  const fields: Record<string, unknown> = { image_url: args.image_url };
  if (args.caption) fields.caption = args.caption;
  if (args.alt_text) fields.alt_text = args.alt_text;
  if (args.location_id) fields.location_id = args.location_id;

  const containerId = await createContainer(client, args.ig_account_id, fields, hooks);
  const status = await waitFinished(client, containerId, hooks);
  if (status !== "FINISHED") throw new ContainerNotReadyError(containerId, status);
  const mediaId = await publishContainer(client, args.ig_account_id, containerId, hooks);
  return { media_id: mediaId, container_ids: [containerId] };
}

export async function publishInstagramReel(
  client: MetaApiClient,
  args: InstagramReelArgs,
  hooks?: PublishHooks
): Promise<InstagramPublishResult> {
  const fields: Record<string, unknown> = {
    media_type: "REELS",
    video_url: args.video_url,
    share_to_feed: args.share_to_feed ?? true,
  };
  if (args.caption) fields.caption = args.caption;

  const containerId = await createContainer(client, args.ig_account_id, fields, hooks);
  const status = await waitFinished(client, containerId, hooks);
  if (status !== "FINISHED") throw new ContainerNotReadyError(containerId, status);
  const mediaId = await publishContainer(client, args.ig_account_id, containerId, hooks);
  return { media_id: mediaId, container_ids: [containerId] };
}

export async function publishInstagramStory(
  client: MetaApiClient,
  args: InstagramStoryArgs,
  hooks?: PublishHooks
): Promise<InstagramPublishResult> {
  const fields: Record<string, unknown> = {
    media_type: "STORIES",
    ...(args.media_type === "IMAGE" ? { image_url: args.media_url } : { video_url: args.media_url }),
  };

  const containerId = await createContainer(client, args.ig_account_id, fields, hooks);
  const status = await waitFinished(client, containerId, hooks);
  if (status !== "FINISHED") throw new ContainerNotReadyError(containerId, status);
  const mediaId = await publishContainer(client, args.ig_account_id, containerId, hooks);
  return { media_id: mediaId, container_ids: [containerId] };
}

export async function publishInstagramCarousel(
  client: MetaApiClient,
  args: InstagramCarouselArgs,
  hooks?: PublishHooks
): Promise<InstagramPublishResult> {
  // Create every item container in parallel, then wait for all of them.
  // Image containers are not ready the moment their id returns either;
  // assembling the parent early fails with 9007/2207027 "Media ID is not available".
  const results = await Promise.allSettled(
    args.items.map(async (item) => {
      const fields: Record<string, unknown> = {
        is_carousel_item: "true",
        ...(item.type === "IMAGE" ? { image_url: item.url } : { video_url: item.url, media_type: "VIDEO" }),
      };
      const id = await createContainer(client, args.ig_account_id, fields, hooks);
      return { id };
    })
  );
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (rejected.length) {
    const created = results
      .filter((r): r is PromiseFulfilledResult<{ id: string }> => r.status === "fulfilled")
      .map((r) => r.value.id);
    throw new Error(
      `Failed to create ${rejected.length} carousel item container(s). ` +
        (created.length ? `Already created: ${created.map((id) => `\`${id}\``).join(", ")}. ` : "") +
        `Errors: ${rejected.map((r) => (r.reason as Error)?.message ?? String(r.reason)).join("; ")}`
    );
  }
  const containers = (results as PromiseFulfilledResult<{ id: string }>[]).map((r) => r.value);

  const statuses = await Promise.all(
    containers.map((c) =>
      client.pollContainerStatus(c.id, "instagram").then((status) => {
        hooks?.onStatus?.(c.id, status);
        return status;
      })
    )
  );
  const failed = containers
    .map((c, i) => ({ id: c.id, status: statuses[i] }))
    .filter((c) => c.status !== "FINISHED");
  if (failed.length) throw new CarouselItemsNotReadyError(failed);
  const containerIds = containers.map((c) => c.id);

  const carouselFields: Record<string, unknown> = {
    media_type: "CAROUSEL",
    children: containerIds.join(","),
  };
  if (args.caption) carouselFields.caption = args.caption;

  const carouselId = await createContainer(client, args.ig_account_id, carouselFields, hooks);
  const mediaId = await publishContainer(client, args.ig_account_id, carouselId, hooks);
  return { media_id: mediaId, container_ids: [...containerIds, carouselId] };
}

/**
 * Dispatch by media_type for callers (the scheduler) that have a validated
 * ScheduledInstagramContent spec. STORY media uses media_url + IMAGE|VIDEO.
 */
export async function publishScheduledInstagram(
  client: MetaApiClient,
  spec: {
    ig_account_id: string;
    media_type: "IMAGE" | "REELS" | "CAROUSEL" | "STORIES";
    image_url?: string;
    video_url?: string;
    items?: Array<{ url: string; type: "IMAGE" | "VIDEO" }>;
    caption?: string;
    alt_text?: string;
    location_id?: string;
    share_to_feed?: boolean;
  },
  hooks?: PublishHooks
): Promise<InstagramPublishResult> {
  switch (spec.media_type) {
    case "IMAGE":
      if (!spec.image_url) throw new Error("IMAGE content requires image_url");
      return publishInstagramPhoto(client, {
        ig_account_id: spec.ig_account_id,
        image_url: spec.image_url,
        caption: spec.caption,
        alt_text: spec.alt_text,
        location_id: spec.location_id,
      }, hooks);
    case "REELS":
      if (!spec.video_url) throw new Error("REELS content requires video_url");
      return publishInstagramReel(client, {
        ig_account_id: spec.ig_account_id,
        video_url: spec.video_url,
        caption: spec.caption,
        share_to_feed: spec.share_to_feed,
      }, hooks);
    case "CAROUSEL":
      if (!spec.items?.length) throw new Error("CAROUSEL content requires items");
      return publishInstagramCarousel(client, {
        ig_account_id: spec.ig_account_id,
        items: spec.items,
        caption: spec.caption,
      }, hooks);
    case "STORIES": {
      const mediaType = spec.image_url ? "IMAGE" : spec.video_url ? "VIDEO" : undefined;
      const mediaUrl = spec.image_url ?? spec.video_url;
      if (!mediaType || !mediaUrl) throw new Error("STORIES content requires exactly one of image_url or video_url");
      return publishInstagramStory(client, {
        ig_account_id: spec.ig_account_id,
        media_url: mediaUrl,
        media_type: mediaType,
      }, hooks);
    }
  }
}

/**
 * Facebook Page story publish: photo stories upload an unpublished Page photo
 * then hit photo_stories; video stories run the three-phase resumable upload
 * on video_stories. Requires the page token to be cached already
 * (client.requirePageToken).
 */
export async function publishFacebookPageStory(
  client: MetaApiClient,
  args: FacebookStoryArgs,
  hooks?: PublishHooks
): Promise<FacebookStoryResult> {
  const pageToken = client.requirePageToken(args.page_id);
  let mediaId: string;
  let result: { id?: string; post_id?: string; success?: boolean };

  if (args.media_type === "photo") {
    const upload = await client.post<{ id: string }>(
      `/${args.page_id}/photos`,
      { url: args.media_url, published: false },
      pageToken
    );
    mediaId = upload.id;
    hooks?.onContainer?.(mediaId);
    hooks?.onPublishAttempt?.();
    result = await client.post(
      `/${args.page_id}/photo_stories`,
      { photo_id: upload.id },
      pageToken
    );
  } else {
    const init = await client.post<{ video_id: string; upload_url: string }>(
      `/${args.page_id}/video_stories`,
      { upload_phase: "start" },
      pageToken
    );
    await client.postUploadUrl(init.upload_url, args.media_url, pageToken);
    mediaId = init.video_id;
    hooks?.onContainer?.(mediaId);
    hooks?.onPublishAttempt?.();
    result = await client.post(
      `/${args.page_id}/video_stories`,
      { upload_phase: "finish", video_id: init.video_id },
      pageToken
    );
  }

  const storyId = result.post_id ?? result.id;
  return { media_id: mediaId, story_id: storyId, result: result as Record<string, unknown> };
}
