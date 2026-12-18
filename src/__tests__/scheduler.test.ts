import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MetaApiClient } from "../services/api.js";
import {
  MetaContentScheduler,
  resetContentSchedulerForTests,
  type ScheduledJob,
} from "../scheduler.js";
import { registerSchedulingTools } from "../tools/scheduling.js";

const NOW = 1_800_000_000; // fixed epoch seconds for deterministic tests
const FUTURE = NOW + 3600;

const IG_IMAGE = {
  ig_account_id: "9001",
  media_type: "IMAGE" as const,
  image_url: "https://example.com/pic.jpg",
  caption: "hello",
};

const IG_REEL = {
  ig_account_id: "9001",
  media_type: "REELS" as const,
  video_url: "https://example.com/clip.mp4",
  caption: "reel",
};

const IG_CAROUSEL = {
  ig_account_id: "9001",
  media_type: "CAROUSEL" as const,
  items: [
    { url: "https://example.com/a.jpg", type: "IMAGE" as const },
    { url: "https://example.com/b.jpg", type: "IMAGE" as const },
  ],
};

const IG_STORY = {
  ig_account_id: "9001",
  media_type: "STORIES" as const,
  image_url: "https://example.com/story.jpg",
};

const FB_STORY = {
  page_id: "123",
  media_url: "https://example.com/fb.jpg",
  media_type: "photo" as const,
};

interface MockClient {
  client: MetaApiClient;
  post: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  pollContainerStatus: ReturnType<typeof vi.fn>;
  postUploadUrl: ReturnType<typeof vi.fn>;
  cachePageToken: ReturnType<typeof vi.fn>;
  getPageToken: ReturnType<typeof vi.fn>;
}

function makeClient(): MockClient {
  let n = 0;
  const post = vi.fn(async (path: string, fields?: Record<string, unknown>) => {
    n += 1;
    if (path.endsWith("/media_publish")) return { id: `media-${n}` };
    if (path.endsWith("/video_stories")) {
      if (fields?.upload_phase === "start") {
        return { video_id: `vid-${n}`, upload_url: "https://rupload.example.com/up" };
      }
      return { success: true, post_id: `story-${n}` };
    }
    if (path.endsWith("/photo_stories")) return { success: true, post_id: `story-${n}` };
    if (path.endsWith("/photos")) return { id: `photo-${n}` };
    return { id: `container-${n}` };
  });
  const get = vi.fn(async (path: string) => {
    if (path === "/me/accounts") {
      return {
        data: [
          {
            id: "123",
            name: "Test Page",
            access_token: "page-token-xyz",
            instagram_business_account: { id: "9001" },
          },
        ],
      };
    }
    // Single-segment GET = permalink lookup for a published media id.
    if (/^\/[A-Za-z0-9_-]+$/.test(path)) {
      const id = path.slice(1);
      return id.startsWith("media-") ? { id, permalink: `https://instagram.example/${id}` } : {};
    }
    return {};
  });
  const pollContainerStatus = vi.fn(async () => "FINISHED");
  const postUploadUrl = vi.fn(async () => undefined);
  const requirePageToken = vi.fn(() => "page-token");
  const getPageToken = vi.fn(() => "page-token" as string | undefined);
  const cachePageToken = vi.fn();
  const client = {
    get,
    post,
    pollContainerStatus,
    postUploadUrl,
    requirePageToken,
    getPageToken,
    cachePageToken,
    sanitizeOutput: (value: string) => value,
  } as unknown as MetaApiClient;
  return { client, post, get, pollContainerStatus, postUploadUrl, cachePageToken, getPageToken };
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "meta-sched-"));
}

describe("MetaContentScheduler", () => {
  let dir: string;
  let now: number;
  let mock: MockClient;
  let scheduler: MetaContentScheduler;

  const setup = (options: { graceSeconds?: number } = {}) => {
    scheduler = new MetaContentScheduler(dir, mock.client, {
      now: () => now,
      graceSeconds: options.graceSeconds ?? 3600,
    });
    return scheduler;
  };

  beforeEach(() => {
    dir = tempDir();
    now = NOW;
    mock = makeClient();
  });

  afterEach(() => {
    scheduler?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const dueJob = async (schedule: () => Promise<ScheduledJob>) => {
    const job = await schedule();
    now = job.scheduled_publish_time + 1;
    return job;
  };

  it("publishes an IMAGE post through the shared container flow", async () => {
    setup();
    const job = await dueJob(() => scheduler.scheduleInstagram(IG_IMAGE, FUTURE));
    expect(job.status).toBe("scheduled");
    await scheduler.runDue();

    const fresh = scheduler.get(job.id);
    expect(fresh.status).toBe("published");
    expect(fresh.media_id).toMatch(/^media-/);
    expect(fresh.container_ids).toHaveLength(1);
    expect(fresh.container_id).toBe(fresh.container_ids[0]);
    expect(fresh.permalink).toContain("instagram.example");
    expect(fresh.verified).toBe(true);
    expect(fresh.history.map((h) => h.status)).toEqual(["scheduled", "publishing", "published"]);

    const paths = mock.post.mock.calls.map(([p]) => p);
    expect(paths).toEqual(["/9001/media", "/9001/media_publish"]);
    expect(mock.pollContainerStatus).toHaveBeenCalledWith(expect.stringMatching(/^container-/), "instagram");
  });

  it("publishes a REELS post", async () => {
    setup();
    const job = await dueJob(() => scheduler.scheduleInstagram(IG_REEL, FUTURE));
    await scheduler.runDue();
    expect(scheduler.get(job.id).status).toBe("published");
    const reelFields = mock.post.mock.calls.find(([p, f]) => p === "/9001/media")?.[1] as Record<string, unknown>;
    expect(reelFields.media_type).toBe("REELS");
    expect(reelFields.share_to_feed).toBe(true); // publish layer defaults share_to_feed to true
  });

  it("publishes a CAROUSEL with item + parent containers recorded", async () => {
    setup();
    const job = await dueJob(() => scheduler.scheduleInstagram(IG_CAROUSEL, FUTURE));
    await scheduler.runDue();
    const fresh = scheduler.get(job.id);
    expect(fresh.status).toBe("published");
    expect(fresh.container_ids).toHaveLength(3); // 2 items + carousel parent
    expect(mock.pollContainerStatus).toHaveBeenCalledTimes(2);
    const carouselCall = mock.post.mock.calls.find(([, f]) => (f as Record<string, unknown>)?.media_type === "CAROUSEL");
    expect((carouselCall?.[1] as Record<string, unknown>).children).toBe(
      fresh.container_ids.slice(0, 2).join(",")
    );
  });

  it("publishes a STORIES post from image_url", async () => {
    setup();
    const job = await dueJob(() => scheduler.scheduleInstagram(IG_STORY, FUTURE));
    await scheduler.runDue();
    expect(scheduler.get(job.id).status).toBe("published");
    const fields = mock.post.mock.calls.find(([p]) => p === "/9001/media")?.[1] as Record<string, unknown>;
    expect(fields.media_type).toBe("STORIES");
    expect(fields.image_url).toBe(IG_STORY.image_url);
  });

  it("publishes a Facebook photo story and records story/media IDs", async () => {
    setup();
    const job = await dueJob(() => scheduler.scheduleFacebookStory(FB_STORY, FUTURE));
    await scheduler.runDue();
    const fresh = scheduler.get(job.id);
    expect(fresh.status).toBe("published");
    expect(fresh.story_id).toMatch(/^story-/);
    expect(fresh.media_id).toMatch(/^photo-/);
    const paths = mock.post.mock.calls.map(([p]) => p);
    expect(paths).toEqual(["/123/photos", "/123/photo_stories"]);
    expect(mock.post).toHaveBeenCalledWith("/123/photos", { url: FB_STORY.media_url, published: false }, "page-token");
  });

  it("publishes a Facebook video story via resumable upload", async () => {
    setup();
    const job = await dueJob(() =>
      scheduler.scheduleFacebookStory({ ...FB_STORY, media_url: "https://example.com/v.mp4", media_type: "video" }, FUTURE)
    );
    await scheduler.runDue();
    const fresh = scheduler.get(job.id);
    expect(fresh.status).toBe("published");
    expect(fresh.story_id).toMatch(/^story-/);
    expect(fresh.media_id).toMatch(/^vid-/);
    expect(mock.postUploadUrl).toHaveBeenCalledWith("https://rupload.example.com/up", "https://example.com/v.mp4", "page-token");
    const phases = mock.post.mock.calls
      .filter(([p]) => p === "/123/video_stories")
      .map(([, f]) => (f as Record<string, unknown>).upload_phase);
    expect(phases).toEqual(["start", "finish"]);
  });

  it("loads the page token from /me/accounts when not cached", async () => {
    mock.getPageToken.mockReturnValue(undefined);
    setup();
    await dueJob(() => scheduler.scheduleFacebookStory(FB_STORY, FUTURE));
    await scheduler.runDue();
    expect(mock.get).toHaveBeenCalledWith("/me/accounts", expect.objectContaining({ fields: expect.stringContaining("access_token") }));
    expect(mock.cachePageToken).toHaveBeenCalledWith("123", "page-token-xyz");
  });

  it("marks a job missed when picked up beyond the grace period", async () => {
    setup({ graceSeconds: 60 });
    const job = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    now = FUTURE + 61; // 61s past scheduled time > 60s grace
    await scheduler.runDue();
    const fresh = scheduler.get(job.id);
    expect(fresh.status).toBe("missed");
    expect(fresh.media_id).toBeUndefined();
    expect(mock.post).not.toHaveBeenCalled();
  });

  it("publishes a job that is late but within the grace period", async () => {
    setup({ graceSeconds: 3600 });
    const job = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    now = FUTURE + 3500; // late but < 1h grace
    await scheduler.runDue();
    expect(scheduler.get(job.id).status).toBe("published");
  });

  it("marks a job uncertain on worker restart and never retries", async () => {
    setup();
    const job = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    // Simulate a crash mid-publish: job file says publishing.
    const path = join(dir, `${job.id}.json`);
    const onDisk = JSON.parse(readFileSync(path, "utf8")) as ScheduledJob;
    onDisk.status = "publishing";
    onDisk.publish_attempted = true;
    writeFileSync(path, JSON.stringify(onDisk));

    // A scheduler instance that never starts the worker must NOT recover —
    // only the lock-holding worker does.
    const idle = new MetaContentScheduler(dir, mock.client, { now: () => now, graceSeconds: 3600 });
    expect(idle.get(job.id).status).toBe("publishing");

    const restarted = setup();
    restarted.start(); // acquires worker lock, then recovers + ticks
    const recovered = restarted.get(job.id);
    expect(recovered.status).toBe("uncertain");
    expect(recovered.error).toContain("Reconcile");

    now = FUTURE + 1;
    await restarted.runDue();
    expect(restarted.get(job.id).status).toBe("uncertain");
    expect(mock.post).not.toHaveBeenCalled();
    restarted.stop();
  });

  it("marks a job uncertain (not failed) when the publish call itself fails", async () => {
    setup();
    mock.post.mockImplementation(async (path: string) => {
      if (path.endsWith("/media_publish")) throw new Error("media_publish denied");
      return { id: `container-${Math.random()}` };
    });
    const job = await dueJob(() => scheduler.scheduleInstagram(IG_IMAGE, FUTURE));
    await scheduler.runDue();
    const fresh = scheduler.get(job.id);
    expect(fresh.status).toBe("uncertain"); // publish was attempted — ambiguous
    expect(fresh.error).toContain("media_publish denied");
    expect(fresh.publish_attempted).toBe(true);
    expect(fresh.container_ids.length).toBeGreaterThan(0);
  });

  it("marks a job failed (retryable state) when container creation fails", async () => {
    setup();
    mock.post.mockRejectedValue(new Error("container create failed"));
    const job = await dueJob(() => scheduler.scheduleInstagram(IG_IMAGE, FUTURE));
    await scheduler.runDue();
    const fresh = scheduler.get(job.id);
    expect(fresh.status).toBe("failed");
    expect(fresh.publish_attempted).toBe(false);
    expect(fresh.error).toContain("container create failed");
  });

  it("cancels a scheduled job and never publishes it", async () => {
    setup();
    const job = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    const cancelled = scheduler.cancel(job.id);
    expect(cancelled.status).toBe("cancelled");

    now = FUTURE + 1;
    await scheduler.runDue();
    expect(scheduler.get(job.id).status).toBe("cancelled");
    expect(mock.post).not.toHaveBeenCalled();
  });

  it("refuses to cancel a job that is not scheduled", async () => {
    setup();
    const job = await dueJob(() => scheduler.scheduleInstagram(IG_IMAGE, FUTURE));
    await scheduler.runDue();
    expect(() => scheduler.cancel(job.id)).toThrow(/Cannot cancel a published job/);
  });

  it("is idempotent when cancelling twice", async () => {
    setup();
    const job = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    scheduler.cancel(job.id);
    expect(scheduler.cancel(job.id).status).toBe("cancelled");
  });

  it("dedupes identical content + time to the same job", async () => {
    setup();
    const a = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    const b = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    expect(b.id).toBe(a.id);
    expect(scheduler.list()).toHaveLength(1);
    const c = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE + 60);
    expect(c.id).not.toBe(a.id);
    expect(scheduler.list()).toHaveLength(2);
  });

  it("rejects scheduled times outside the 10min–75day window", async () => {
    setup();
    await expect(scheduler.scheduleInstagram(IG_IMAGE, NOW + 300)).rejects.toThrow(/10 minutes and 75 days/);
    await expect(scheduler.scheduleInstagram(IG_IMAGE, NOW + 76 * 86400)).rejects.toThrow(/10 minutes and 75 days/);
    await expect(scheduler.scheduleInstagram(IG_IMAGE, NOW + 600)).resolves.toMatchObject({ status: "scheduled" });
  });

  it("rejects Instagram accounts not linked to an accessible page", async () => {
    setup();
    await expect(
      scheduler.scheduleInstagram({ ...IG_IMAGE, ig_account_id: "9999" }, FUTURE)
    ).rejects.toThrow(/not linked to an accessible Page/);
  });

  it("rejects Facebook story media that is not a credential-free HTTPS URL", async () => {
    setup();
    await expect(
      scheduler.scheduleFacebookStory({ ...FB_STORY, media_url: "http://example.com/x.jpg" }, FUTURE)
    ).rejects.toThrow(/public HTTPS/);
    await expect(
      scheduler.scheduleFacebookStory({ ...FB_STORY, media_url: "https://user:pw@example.com/x.jpg" }, FUTURE)
    ).rejects.toThrow(/public HTTPS/);
  });

  it("refuses to cancel while the job lock is held", async () => {
    setup();
    const job = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    mkdirSync(join(dir, ".locks", job.id), { recursive: true });
    expect(() => scheduler.cancel(job.id)).toThrow(/being processed/);
    rmSync(join(dir, ".locks", job.id), { recursive: true, force: true });
    expect(scheduler.cancel(job.id).status).toBe("cancelled");
  });

  it("does not run the worker while another live process holds the worker lock", async () => {
    // Simulate a live peer: worker lock dir with this (alive) pid.
    mkdirSync(join(dir, ".worker"), { recursive: true });
    writeFileSync(join(dir, ".worker", "pid"), String(process.pid));

    setup();
    const job = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    now = FUTURE + 1;
    scheduler.start();
    await new Promise((r) => setTimeout(r, 20));
    expect(scheduler.get(job.id).status).toBe("scheduled"); // tick never ran
    expect(mock.post).not.toHaveBeenCalled();
  });

  it("takes over a stale worker lock from a dead pid", async () => {
    mkdirSync(join(dir, ".worker"), { recursive: true });
    writeFileSync(join(dir, ".worker", "pid"), "999999"); // no such pid

    setup();
    const job = await scheduler.scheduleInstagram(IG_IMAGE, FUTURE);
    now = FUTURE + 1;
    scheduler.start();
    // start() fires an immediate tick — give the async publish a moment.
    await vi.waitFor(() => expect(scheduler.get(job.id).status).toBe("published"));
    scheduler.stop();
  });

  it("ticks every 30 seconds once started", async () => {
    vi.useFakeTimers();
    try {
      setup();
      const spy = vi.spyOn(scheduler, "runDue");
      scheduler.start();
      expect(spy).toHaveBeenCalledTimes(1); // immediate tick
      await vi.advanceTimersByTimeAsync(30_000);
      expect(spy).toHaveBeenCalledTimes(2);
      scheduler.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("scheduling tools", () => {
  const OLD_ENV = { ...process.env };
  let dir: string;
  let tools: Map<string, any>;
  let mock: MockClient;

  const setupTools = () => {
    tools.clear();
    const server = {
      registerTool(name: string, config: any, run: any) {
        tools.set(name, { config, run });
      },
    } as unknown as McpServer;
    registerSchedulingTools(server, mock.client);
    return tools;
  };

  const REAL_FUTURE = () => Math.floor(Date.now() / 1000) + 3600;

  const call = (name: string, args: any) => {
    const tool = tools.get(name);
    return tool.run(tool.config.inputSchema.parse(args));
  };

  beforeEach(() => {
    process.env = { ...OLD_ENV };
    delete process.env.META_SCHEDULER;
    delete process.env.META_SCHEDULER_DIR;
    delete process.env.META_SCHEDULER_GRACE_SECONDS;
    resetContentSchedulerForTests();
    dir = tempDir();
    mock = makeClient();
    tools = new Map();
    setupTools();
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
    resetContentSchedulerForTests();
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns a structured SCHEDULER_DISABLED error for all four tools when META_SCHEDULER is unset", async () => {
    for (const [name, args] of [
      ["meta_schedule_instagram_content", { ig_account_id: "9001", media_type: "IMAGE", image_url: "https://example.com/x.jpg", scheduled_publish_time: REAL_FUTURE() }],
      ["meta_schedule_facebook_story", { page_id: "123", media_url: "https://example.com/x.jpg", media_type: "photo", scheduled_publish_time: REAL_FUTURE() }],
      ["meta_list_scheduled_content", {}],
      ["meta_cancel_scheduled_content", { schedule_id: "a".repeat(64) }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("SCHEDULER_DISABLED");
      expect(result.content[0].text).toContain("META_SCHEDULER=1");
    }
  });

  it("schedules Instagram content when enabled and returns the job record", async () => {
    process.env.META_SCHEDULER = "1";
    process.env.META_SCHEDULER_DIR = dir;
    const at = REAL_FUTURE();
    const result = await call("meta_schedule_instagram_content", {
      ig_account_id: "9001",
      media_type: "IMAGE",
      image_url: "https://example.com/pic.jpg",
      caption: "hi",
      scheduled_publish_time: at,
    });
    expect(result.isError).toBeUndefined();
    const job = JSON.parse(result.content[0].text);
    expect(job.status).toBe("scheduled");
    expect(job.kind).toBe("instagram");
    expect(job.id).toMatch(/^[a-f0-9]{64}$/);
    expect(job.scheduled_publish_time).toBe(at);
  });

  it("dedupes an identical schedule call at the tool layer", async () => {
    process.env.META_SCHEDULER = "1";
    process.env.META_SCHEDULER_DIR = dir;
    const at = REAL_FUTURE();
    const args = {
      ig_account_id: "9001",
      media_type: "IMAGE",
      image_url: "https://example.com/pic.jpg",
      scheduled_publish_time: at,
    };
    const a = JSON.parse((await call("meta_schedule_instagram_content", args)).content[0].text);
    const b = JSON.parse((await call("meta_schedule_instagram_content", args)).content[0].text);
    expect(b.id).toBe(a.id);
  });

  it("lists and cancels jobs through the tools", async () => {
    process.env.META_SCHEDULER = "1";
    process.env.META_SCHEDULER_DIR = dir;
    const job = JSON.parse(
      (await call("meta_schedule_instagram_content", {
        ig_account_id: "9001",
        media_type: "IMAGE",
        image_url: "https://example.com/pic.jpg",
        scheduled_publish_time: REAL_FUTURE(),
      })).content[0].text
    );

    const list = JSON.parse((await call("meta_list_scheduled_content", { status: "scheduled" })).content[0].text);
    expect(list.total).toBe(1);
    expect(list.data[0].id).toBe(job.id);

    const cancelled = JSON.parse((await call("meta_cancel_scheduled_content", { schedule_id: job.id })).content[0].text);
    expect(cancelled.status).toBe("cancelled");

    const after = JSON.parse((await call("meta_list_scheduled_content", { status: "scheduled" })).content[0].text);
    expect(after.total).toBe(0);
  });

  it("rejects invalid media_type/content combinations at the schema layer", () => {
    const tool = tools.get("meta_schedule_instagram_content");
    expect(() =>
      tool.config.inputSchema.parse({
        ig_account_id: "9001",
        media_type: "REELS",
        image_url: "https://example.com/pic.jpg", // REELS requires video_url
        scheduled_publish_time: REAL_FUTURE(),
      })
    ).toThrow();
  });
});
