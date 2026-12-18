import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { MetaApiClient } from "./services/api.js";
import { handleApiError } from "./services/utils.js";
import {
  publishFacebookPageStory,
  publishScheduledInstagram,
  type FacebookStoryArgs,
  type PublishHooks,
} from "./publish.js";

export const ScheduledInstagramContent = z
  .object({
    ig_account_id: z.string().regex(/^\d+$/),
    media_type: z.enum(["IMAGE", "REELS", "CAROUSEL", "STORIES"]),
    image_url: z.string().url().optional(),
    video_url: z.string().url().optional(),
    items: z
      .array(z.object({ url: z.string().url(), type: z.enum(["IMAGE", "VIDEO"]) }).strict())
      .min(2)
      .max(10)
      .optional(),
    caption: z.string().optional(),
    alt_text: z.string().optional(),
    location_id: z.string().optional(),
    share_to_feed: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const invalid =
      v.media_type === "CAROUSEL"
        ? !v.items || !!v.image_url || !!v.video_url
        : v.media_type === "IMAGE"
          ? !v.image_url || !!v.video_url || !!v.items
          : v.media_type === "REELS"
            ? !v.video_url || !!v.image_url || !!v.items
            : !!v.items || Number(!!v.image_url) + Number(!!v.video_url) !== 1;
    if (invalid) {
      ctx.addIssue({ code: "custom", message: "Supply only the media fields required by media_type" });
    }
    if ((v.alt_text || v.location_id) && v.media_type !== "IMAGE") {
      ctx.addIssue({ code: "custom", message: "alt_text and location_id are supported only for IMAGE posts" });
    }
    if (v.share_to_feed !== undefined && v.media_type !== "REELS") {
      ctx.addIssue({ code: "custom", message: "share_to_feed applies only to REELS" });
    }
    if (v.media_type === "STORIES" && (v.caption || v.alt_text || v.location_id)) {
      ctx.addIssue({ code: "custom", message: "Story captions/location/alt text are not supported" });
    }
  });
export type ScheduledInstagramContent = z.infer<typeof ScheduledInstagramContent>;

export const ScheduledFacebookStoryContent = z
  .object({
    page_id: z.string().regex(/^\d+$/),
    media_url: z.string().url(),
    media_type: z.enum(["photo", "video"]),
  })
  .strict();
export type ScheduledFacebookStoryContent = z.infer<typeof ScheduledFacebookStoryContent>;

export type ScheduleStatus =
  | "scheduled"
  | "publishing"
  | "published"
  | "failed"
  | "uncertain"
  | "cancelled"
  | "missed";

export interface ScheduleHistoryEntry {
  status: ScheduleStatus;
  at: string;
}

export interface ScheduledJob {
  id: string;
  fingerprint: string;
  kind: "instagram" | "facebook_story";
  content: ScheduledInstagramContent | ScheduledFacebookStoryContent;
  scheduled_publish_time: number;
  status: ScheduleStatus;
  created_at: string;
  updated_at: string;
  container_ids: string[];
  history: ScheduleHistoryEntry[];
  container_id?: string;
  media_id?: string;
  story_id?: string;
  permalink?: string;
  published_url?: string;
  published_at?: string;
  publish_attempted?: boolean;
  verified?: boolean;
  error?: string;
}

export function schedulerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.META_SCHEDULER === "1";
}

export function defaultSchedulerDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.META_SCHEDULER_DIR ?? join(homedir(), ".local", "state", "meta-mcp-server");
}

export function schedulerGraceSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number.parseInt(env.META_SCHEDULER_GRACE_SECONDS ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3600;
}

export function validateScheduleTime(time: number, nowSeconds: number, maxDays = 75): void {
  if (!Number.isInteger(time) || time < nowSeconds + 600 || time > nowSeconds + maxDays * 86400) {
    throw new Error(
      `Scheduled time must be a Unix timestamp (seconds) between 10 minutes and ${maxDays} days in the future.`
    );
  }
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]]))
      : x
  );

const isFacebookJob = (job: ScheduledJob): job is ScheduledJob & { content: ScheduledFacebookStoryContent } =>
  job.kind === "facebook_story";

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Persistent content scheduler for media Meta cannot schedule natively
 * (Instagram posts/reels/carousels/stories, Facebook Page stories).
 *
 * One JSON file per job inside `directory`; writes are atomic (tmp + rename +
 * fsync). A worker lock directory (atomic mkdir, pid-checked) ensures only one
 * process publishes; per-job lock directories serialize publish vs cancel.
 * At-most-once: jobs found in `publishing` at startup become `uncertain` and
 * are never retried automatically.
 */
export class MetaContentScheduler {
  private busy = false;
  private timer?: NodeJS.Timeout;
  private workerLockHeld = false;
  private readonly locksDir: string;
  private readonly workerLockDir: string;

  constructor(
    readonly directory: string,
    private client: MetaApiClient,
    private readonly options: { now?: () => number; graceSeconds?: number } = {}
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.locksDir = join(directory, ".locks");
    mkdirSync(this.locksDir, { recursive: true, mode: 0o700 });
    this.workerLockDir = join(directory, ".worker");
  }

  private nowSeconds(): number {
    return this.options.now ? this.options.now() : Date.now() / 1000;
  }

  private graceSeconds(): number {
    return this.options.graceSeconds ?? schedulerGraceSeconds();
  }

  private jobPath(id: string): string {
    return join(this.directory, `${id}.json`);
  }

  /** Atomic job write: tmp file + fsync + rename + directory fsync. */
  private writeJobFile(job: ScheduledJob): void {
    const path = this.jobPath(job.id);
    const temp = `${path}.${randomUUID()}.tmp`;
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(job));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      renameSync(temp, path);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    const dir = openSync(this.directory, "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  }

  private save(job: ScheduledJob): void {
    const path = this.jobPath(job.id);
    const previous = existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as ScheduledJob)
      : undefined;
    const nowIso = new Date(this.nowSeconds() * 1000).toISOString();
    if (!job.history?.length) {
      job.history = [{ status: previous?.status ?? job.status, at: previous?.updated_at ?? job.created_at }];
    } else if (previous && previous.status !== job.status) {
      job.history.push({ status: job.status, at: nowIso });
    }
    job.updated_at = nowIso;
    this.writeJobFile(job);
  }

  private saveNew(job: ScheduledJob): void {
    job.history = [{ status: job.status, at: job.created_at }];
    this.writeJobFile(job);
  }

  private acquire(dir: string, key: string): boolean {
    try {
      mkdirSync(join(dir, key), { mode: 0o700 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  }

  private release(dir: string, key: string): void {
    rmSync(join(dir, key), { recursive: true, force: true });
  }

  /** Atomic mkdir worker claim with stale-pid takeover. */
  private acquireWorkerLock(): boolean {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        mkdirSync(this.workerLockDir, { mode: 0o700 });
        writeFileSync(join(this.workerLockDir, "pid"), String(process.pid));
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const pidFile = join(this.workerLockDir, "pid");
        const pid = existsSync(pidFile) ? Number.parseInt(readFileSync(pidFile, "utf8"), 10) : NaN;
        if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) return false;
        // Stale lock from a dead process — take it over once.
        rmSync(this.workerLockDir, { recursive: true, force: true });
      }
    }
    return false;
  }

  private validateId(id: string): void {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid schedule ID");
  }

  get(id: string): ScheduledJob {
    this.validateId(id);
    return JSON.parse(readFileSync(this.jobPath(id), "utf8")) as ScheduledJob;
  }

  list(): ScheduledJob[] {
    return readdirSync(this.directory)
      .filter((n) => /^[a-f0-9]{64}\.json$/.test(n))
      .map((n) => this.get(n.slice(0, -5)))
      .sort((a, b) => a.scheduled_publish_time - b.scheduled_publish_time);
  }

  private async authorizeInstagramAccount(accountId: string): Promise<void> {
    const pages = await this.client.get<{
      data: Array<{ id: string; instagram_business_account?: { id: string } }>;
    }>("/me/accounts", { fields: "id,instagram_business_account", limit: 100 });
    if (!pages.data?.some((p) => p.instagram_business_account?.id === accountId)) {
      throw new Error(
        "Instagram account is not linked to an accessible Page. Verify with meta_list_instagram_accounts."
      );
    }
  }

  /** Make sure the page token for a Facebook story job is cached. */
  private async ensurePageToken(pageId: string): Promise<void> {
    if (this.client.getPageToken(pageId)) return;
    const pages = await this.client.get<{
      data: Array<{ id: string; access_token?: string }>;
    }>("/me/accounts", { fields: "id,access_token", limit: 100 });
    const page = pages.data?.find((p) => p.id === pageId);
    if (!page) {
      throw new Error(`Facebook Page ${pageId} is not accessible to this Meta account.`);
    }
    if (page.access_token) this.client.cachePageToken(pageId, page.access_token);
    this.client.requirePageToken(pageId);
  }

  private async enqueue(
    kind: ScheduledJob["kind"],
    content: ScheduledJob["content"],
    time: number
  ): Promise<ScheduledJob> {
    validateScheduleTime(time, this.nowSeconds());
    const fingerprint = createHash("sha256")
      .update(canonical({ kind, content, time }))
      .digest("hex");
    if (!this.acquire(this.locksDir, "enqueue")) {
      throw new Error("Schedule queue is busy; retry shortly.");
    }
    try {
      const existing = this.list().find(
        (job) => job.fingerprint === fingerprint && job.status !== "cancelled"
      );
      if (existing) return existing;
      const now = new Date(this.nowSeconds() * 1000).toISOString();
      const job: ScheduledJob = {
        id: fingerprint,
        fingerprint,
        kind,
        content,
        scheduled_publish_time: time,
        status: "scheduled",
        created_at: now,
        updated_at: now,
        container_ids: [],
        history: [],
      };
      this.saveNew(job);
      return job;
    } finally {
      this.release(this.locksDir, "enqueue");
    }
  }

  async scheduleInstagram(content: ScheduledInstagramContent, time: number): Promise<ScheduledJob> {
    const parsed = ScheduledInstagramContent.parse(content);
    await this.authorizeInstagramAccount(parsed.ig_account_id);
    return this.enqueue("instagram", parsed, time);
  }

  async scheduleFacebookStory(
    content: ScheduledFacebookStoryContent,
    time: number
  ): Promise<ScheduledJob> {
    const parsed = ScheduledFacebookStoryContent.parse(content);
    const url = new URL(parsed.media_url);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("Story media must use a public HTTPS URL without embedded credentials.");
    }
    await this.ensurePageToken(parsed.page_id);
    return this.enqueue("facebook_story", parsed, time);
  }

  cancel(id: string): ScheduledJob {
    this.validateId(id);
    if (!this.acquire(this.locksDir, id)) {
      throw new Error("Cannot cancel while this job is being processed; query its current state first.");
    }
    try {
      const job = this.get(id);
      if (job.status === "cancelled") return job;
      if (job.status !== "scheduled") {
        throw new Error(`Cannot cancel a ${job.status} job. Reconcile it first.`);
      }
      job.status = "cancelled";
      this.save(job);
      return job;
    } finally {
      this.release(this.locksDir, id);
    }
  }

  /** Start the 30s worker. Only one process per directory actually publishes. */
  start(): void {
    if (this.timer) return;
    if (!this.acquireWorkerLock()) {
      console.error(
        `[meta-scheduler] Another live process holds the worker lock for ${this.directory}; this process will not publish scheduled content.`
      );
      return;
    }
    this.workerLockHeld = true;
    // This process is the only worker — recover jobs a crashed predecessor
    // left mid-publish (they may or may not exist on Meta: mark uncertain,
    // never retry), then clear per-job locks it may have leaked.
    for (const job of this.list()) {
      if (job.status === "publishing") {
        job.status = "uncertain";
        job.error =
          "Worker restarted while publishing. Reconcile Meta (check container/media/story IDs) before any new publication.";
        this.save(job);
      }
    }
    for (const entry of readdirSync(this.locksDir)) {
      rmSync(join(this.locksDir, entry), { recursive: true, force: true });
    }
    const tick = () => {
      void this.runDue().catch(() => {
        console.error("[meta-scheduler] Worker tick failed; inspect job records.");
      });
    };
    this.timer = setInterval(tick, 30_000);
    this.timer.unref();
    tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.workerLockHeld) {
      rmSync(this.workerLockDir, { recursive: true, force: true });
      this.workerLockHeld = false;
    }
  }

  async runDue(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const entry of this.list()) {
        if (entry.status !== "scheduled") continue;
        if (!this.acquire(this.locksDir, entry.id)) continue;
        try {
          const job = this.get(entry.id);
          if (job.status !== "scheduled" || job.scheduled_publish_time > this.nowSeconds()) continue;
          if (this.nowSeconds() - job.scheduled_publish_time > this.graceSeconds()) {
            job.status = "missed";
            job.error = `More than ${this.graceSeconds()}s late; not published. Schedule it again explicitly if still wanted.`;
            this.save(job);
            continue;
          }
          // Persist the in-flight state BEFORE calling Meta — a crash here
          // leaves an auditable record, and startup recovery marks it uncertain.
          job.status = "publishing";
          job.publish_attempted = false;
          job.error = undefined;
          this.save(job);
          try {
            await this.publish(job);
            job.status = "published";
            this.save(job);
          } catch (error) {
            job.status = job.publish_attempted ? "uncertain" : "failed";
            job.error = this.client.sanitizeOutput(handleApiError(error));
            this.save(job);
          }
        } finally {
          this.release(this.locksDir, entry.id);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private publishHooks(job: ScheduledJob): PublishHooks {
    return {
      onContainer: (id) => {
        job.container_ids.push(id);
        this.save(job);
      },
      onPublishAttempt: () => {
        job.publish_attempted = true;
        this.save(job);
      },
    };
  }

  private async publish(job: ScheduledJob): Promise<void> {
    if (isFacebookJob(job)) {
      const content = job.content as ScheduledFacebookStoryContent;
      await this.ensurePageToken(content.page_id);
      const hooks = this.publishHooks(job);
      const result = await publishFacebookPageStory(
        this.client,
        content as FacebookStoryArgs,
        hooks
      );
      job.story_id = result.story_id;
      job.media_id = result.media_id;
      job.published_at = new Date(this.nowSeconds() * 1000).toISOString();
      const postId = result.result.post_id;
      if (typeof postId === "string" && /^https?:\/\//.test(postId)) job.published_url = postId;
      const url = result.result.url;
      if (typeof url === "string" && /^https?:\/\//.test(url)) job.published_url = url;
      return;
    }

    const content = job.content as ScheduledInstagramContent;
    await this.authorizeInstagramAccount(content.ig_account_id);
    const hooks = this.publishHooks(job);
    const result = await publishScheduledInstagram(this.client, content, hooks);
    job.media_id = result.media_id;
    job.container_id = result.container_ids[result.container_ids.length - 1];
    try {
      const media = await this.client.get<{ id: string; permalink?: string }>(`/${result.media_id}`, {
        fields: "id,permalink",
      });
      job.verified = media.id === result.media_id;
      job.permalink = media.permalink;
    } catch {
      job.verified = false;
    }
  }
}

let sharedScheduler: MetaContentScheduler | null = null;
let sharedSchedulerDir: string | undefined;

/**
 * Process-wide scheduler singleton. Returns null unless META_SCHEDULER=1 —
 * schedule tools then report a structured disabled error. The worker is only
 * started via startContentScheduler (called once at process startup).
 */
export function getContentScheduler(client: MetaApiClient): MetaContentScheduler | null {
  if (!schedulerEnabled()) return null;
  const dir = defaultSchedulerDir();
  if (!sharedScheduler || sharedSchedulerDir !== dir) {
    sharedScheduler?.stop();
    sharedScheduler = new MetaContentScheduler(dir, client);
    sharedSchedulerDir = dir;
  }
  return sharedScheduler;
}

export function startContentScheduler(client: MetaApiClient): MetaContentScheduler | null {
  const scheduler = getContentScheduler(client);
  scheduler?.start();
  return scheduler;
}

export function resetContentSchedulerForTests(): void {
  sharedScheduler?.stop();
  sharedScheduler = null;
  sharedSchedulerDir = undefined;
}
