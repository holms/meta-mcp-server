---
name: schedule-meta-posts
description: Schedule Facebook Page and Instagram posts/stories for later publication via the meta MCP server — native FB scheduling, the persistent content scheduler for Instagram/Stories, and the Devin-session fallback
---

## Schedule Meta Posts

### Overview

Schedule content on Facebook Pages and Instagram via the `meta` MCP server (`@holms/meta-mcp-server`). Three mechanisms exist depending on the content type — pick the right one.

### Mechanism selection

| Content | Mechanism | Window |
|---|---|---|
| FB Page text/photo/carousel post | **Native** — `published=false` + `scheduled_publish_time` on `meta_create_post`, `meta_create_photo_post`, `meta_publish_page_carousel` | 10 min – 30 days |
| FB Page Story (photo/video) | **Scheduler** — `meta_schedule_facebook_story` (needs `META_SCHEDULER=1`) | 10 min – 75 days |
| Instagram photo/Reel/carousel/Story | **Scheduler** — `meta_schedule_instagram_content` (needs `META_SCHEDULER=1`) | 10 min – 75 days |

Instagram has NO native scheduling — `scheduled_publish_time` on the regular publish tools is silently ignored (the post goes live instantly). Never use it.

### Native Facebook scheduling

```
meta_create_post / meta_create_photo_post / meta_publish_page_carousel
  published: false
  scheduled_publish_time: <unix seconds>
```

Meta hosts the queue — no process needs to stay alive. Manage the queue in the FB Page UI or via `meta_get_scheduled_posts`. Known quirk: `scheduled_publish_time` renders as 1970 in `meta_get_scheduled_posts` output (seconds-vs-ms display bug) — the post itself is scheduled correctly; verify via `GET /{page}/scheduled_posts` if needed.

### Persistent scheduler (Instagram + FB Stories)

Requires the MCP server running with `META_SCHEDULER=1` as a **persistent process** — recommended deployment is HTTP mode (`MCP_TRANSPORT=http` + `MCP_HTTP_TOKEN`), because a stdio server exits when the MCP client disconnects and queued jobs won't publish.

```
META_SCHEDULER=1 MCP_TRANSPORT=http MCP_HTTP_PORT=3333 MCP_HTTP_TOKEN=<32+ chars> node dist/index.js
```

Tools:

- `meta_schedule_instagram_content` — `ig_account_id`, `media_type` (IMAGE | REELS | CAROUSEL | STORIES), `image_url`/`video_url`/`items`, `caption`, `scheduled_publish_time` (unix **seconds**)
- `meta_schedule_facebook_story` — `page_id`, `media_url`, `media_type` (photo|video), `scheduled_publish_time`
- `meta_list_scheduled_content` — filter by status: scheduled | publishing | published | failed | uncertain | cancelled | missed
- `meta_cancel_scheduled_content` — only while status is `scheduled` (keep the 64-hex `schedule_id` returned at creation)

If the server returns `SCHEDULER_DISABLED`, the env var isn't set or the process isn't running — do NOT retry; switch to the fallback below.

Job semantics: at-most-once publishing; if the process is down at the scheduled time the job becomes `missed` after `META_SCHEDULER_GRACE_SECONDS` (default 1h). Identical content at the same time returns the existing job (idempotent).

### Fallback: Devin scheduled session

When the scheduler isn't hosted, schedule a Devin session/automation to run at the publish time and call the regular publish tools (`meta_publish_instagram_*`, `meta_publish_page_story`). This is the preferred mode when there is no always-on process — the "schedule" lives in Devin, not in the MCP server.

### Media rules

- All media URLs must be **public HTTPS** and stay reachable until publish time — for assets hosted on `assets.otaku.lt` this is fine; Discord CDN links expire, re-fetch fresh URLs before scheduling.
- IG video stories: **≤60s** — split longer clips with `ffmpeg -ss/-t -c copy` first.
- IG carousel: 2–10 items `{url, type: IMAGE|VIDEO}`.
- IG REELS: `video_url` required; `share_to_feed` defaults true.
- No captions on STORIES (IG or FB).

### Page/account IDs

Use `meta_list_pages` / `meta_list_instagram_accounts` to discover IDs — or the `meta-context` skill's `.agents/meta-context.md` if the project uses the skills bundle. `meta_list_pages` must be called first in a session to cache page tokens before page tools work.

### MCP usage rules

- ALWAYS use MCP tools; NEVER call Graph API directly when a tool exists.
- If a tool errors, fix/restart the MCP server rather than bypassing it.
