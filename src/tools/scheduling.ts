import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MetaApiClient } from "../services/api.js";
import { errorResult } from "../services/utils.js";
import {
  getContentScheduler,
  ScheduledFacebookStoryContent,
  ScheduledInstagramContent,
  type ScheduleStatus,
} from "../scheduler.js";

const SCHEDULE_STATUSES = [
  "scheduled",
  "publishing",
  "published",
  "failed",
  "uncertain",
  "cancelled",
  "missed",
] as const;

function schedulerDisabledResult() {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            code: "SCHEDULER_DISABLED",
            message:
              "The content scheduler is disabled on this server. Scheduled content is stored and published by a long-running meta-mcp-server process — nothing is queued or published while it is off.",
            enable:
              "Set META_SCHEDULER=1 (and optionally META_SCHEDULER_DIR, META_SCHEDULER_GRACE_SECONDS) and restart the server. Run it as a persistent process — HTTP mode (MCP_TRANSPORT=http) is the recommended deployment since stdio servers exit when the MCP client disconnects.",
          },
          null,
          2
        ),
      },
    ],
  };
}

function jsonResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

export function registerSchedulingTools(server: McpServer, client: MetaApiClient): void {
  server.registerTool(
    "meta_schedule_instagram_content",
    {
      title: "Schedule Instagram Content",
      description: `Schedules an Instagram photo, Reel, carousel, or Story for later publication by the persistent scheduler (META_SCHEDULER=1).

The Instagram Content Publishing API cannot schedule natively — this stores a job that a running meta-mcp-server process publishes when due. The process must stay running; if it is offline at the scheduled time the job becomes "missed" after the grace period.

Args:
  - ig_account_id (string): Instagram professional account ID
  - media_type (enum): IMAGE | REELS | CAROUSEL | STORIES
  - image_url (string): Public image URL — required for IMAGE; for STORIES exactly one of image_url/video_url
  - video_url (string): Public video URL — required for REELS; for STORIES exactly one of image_url/video_url
  - items (array): 2–10 {url, type: IMAGE|VIDEO} — required for CAROUSEL
  - caption (string, optional): Caption (not for STORIES)
  - alt_text (string, optional): IMAGE only
  - location_id (string, optional): IMAGE only
  - share_to_feed (boolean, optional): REELS only, default true
  - scheduled_publish_time (number): Unix timestamp in seconds, 10 minutes to 75 days ahead

Identical content scheduled for the same time returns the existing job. Returns the job record including its schedule ID — keep it for meta_list_scheduled_content / meta_cancel_scheduled_content.`,
      inputSchema: z
        .object({
          ig_account_id: ScheduledInstagramContent.shape.ig_account_id,
          media_type: ScheduledInstagramContent.shape.media_type,
          image_url: ScheduledInstagramContent.shape.image_url,
          video_url: ScheduledInstagramContent.shape.video_url,
          items: ScheduledInstagramContent.shape.items,
          caption: ScheduledInstagramContent.shape.caption,
          alt_text: ScheduledInstagramContent.shape.alt_text,
          location_id: ScheduledInstagramContent.shape.location_id,
          share_to_feed: ScheduledInstagramContent.shape.share_to_feed,
          scheduled_publish_time: z
            .number()
            .int()
            .describe("Unix timestamp in seconds, 10 minutes to 75 days ahead"),
        })
        .strict()
        .superRefine((args, ctx) => {
          const { scheduled_publish_time: _t, ...content } = args;
          const parsed = ScheduledInstagramContent.safeParse(content);
          if (!parsed.success) {
            for (const issue of parsed.error.issues) {
              ctx.addIssue({ code: "custom", message: issue.message });
            }
          }
        }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const scheduler = getContentScheduler(client);
        if (!scheduler) return schedulerDisabledResult();
        const { scheduled_publish_time, ...contentArgs } = args;
        const content = ScheduledInstagramContent.parse(contentArgs);
        const job = await scheduler.scheduleInstagram(content, scheduled_publish_time);
        return jsonResult(job);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_schedule_facebook_story",
    {
      title: "Schedule Facebook Page Story",
      description: `Schedules a Facebook Page photo or video Story for later publication by the persistent scheduler (META_SCHEDULER=1).

Facebook does not natively schedule Stories through the API — this stores a job that a running meta-mcp-server process publishes via the same flow as meta_publish_page_story when due. The process must stay running; overdue jobs become "missed".

Args:
  - page_id (string): Facebook Page ID (must be accessible; its token is loaded automatically)
  - media_url (string): Public HTTPS URL of the image or video
  - media_type (enum): photo | video
  - scheduled_publish_time (number): Unix timestamp in seconds, 10 minutes to 75 days ahead

Identical content scheduled for the same time returns the existing job. Returns the job record including its schedule ID.`,
      inputSchema: z
        .object({
          page_id: ScheduledFacebookStoryContent.shape.page_id,
          media_url: ScheduledFacebookStoryContent.shape.media_url,
          media_type: ScheduledFacebookStoryContent.shape.media_type,
          scheduled_publish_time: z
            .number()
            .int()
            .describe("Unix timestamp in seconds, 10 minutes to 75 days ahead"),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ page_id, media_url, media_type, scheduled_publish_time }) => {
      try {
        const scheduler = getContentScheduler(client);
        if (!scheduler) return schedulerDisabledResult();
        const content = ScheduledFacebookStoryContent.parse({ page_id, media_url, media_type });
        const job = await scheduler.scheduleFacebookStory(content, scheduled_publish_time);
        return jsonResult(job);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_list_scheduled_content",
    {
      title: "List Scheduled Content",
      description: `Lists jobs in the persistent content scheduler (Instagram content and Facebook Page stories).

Args:
  - status (enum, optional): Filter by scheduled | publishing | published | failed | uncertain | cancelled | missed
  - limit (number, optional): Max jobs to return, newest first is NOT guaranteed — jobs are sorted by scheduled time (default 50, max 200)

Each job includes its schedule ID, kind, content spec, scheduled_publish_time, status, container/media/story IDs once published, permalink, and error details. "scheduled" means queued, not yet published.`,
      inputSchema: z
        .object({
          status: z.enum(SCHEDULE_STATUSES).optional(),
          limit: z.number().int().min(1).max(200).default(50),
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ status, limit }) => {
      try {
        const scheduler = getContentScheduler(client);
        if (!scheduler) return schedulerDisabledResult();
        const filtered = scheduler
          .list()
          .filter((job) => !status || (job.status as ScheduleStatus) === status)
          .slice(-limit);
        return jsonResult({ data: filtered, total: filtered.length });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_cancel_scheduled_content",
    {
      title: "Cancel Scheduled Content",
      description: `Cancels a job that is still "scheduled" in the persistent content scheduler.

Only scheduled jobs can be cancelled — once a job enters publishing/published/failed/uncertain/missed it must be reconciled manually. Cancellation is idempotent and keeps the job record for audit.`,
      inputSchema: z
        .object({
          schedule_id: z.string().regex(/^[a-f0-9]{64}$/).describe("Schedule ID from meta_schedule_* / meta_list_scheduled_content"),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ schedule_id }) => {
      try {
        const scheduler = getContentScheduler(client);
        if (!scheduler) return schedulerDisabledResult();
        return jsonResult(scheduler.cancel(schedule_id));
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
