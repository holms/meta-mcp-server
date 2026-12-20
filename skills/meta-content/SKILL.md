---
name: meta-content
description: Organic content operations for Facebook Pages, Instagram and Threads via the meta MCP server — content calendars, drafting in brand voice, cross-posting, native FB scheduling, and IG/Stories scheduling through the built-in scheduler or a Devin-session fallback. Use when the user asks to write, schedule, publish or repurpose posts for their page(s).
---

## Meta Content — organic posting

### Overview

Turn an idea into published posts across the page's platforms. Works with one platform or all three (FB Page, IG, Threads). Read `.agents/meta-context.md` first for assets, voice, pillars and guardrails. If missing, run `meta-context` first.

### Use cases this covers

- "Составь контент-план на 2 недели" — calendar of topics per platform per day
- "Запости/запланируй пост про X" — draft → approve → publish or schedule
- "Переработай этот анонс под каждую платформу" — one asset → platform-native variants
- "Что запланировано на эту неделю?" — audit the queue before adding more

### Step 0 — Know your queue

- FB native scheduled posts: `meta_get_scheduled_posts`
- IG/Stories scheduler jobs (if `META_SCHEDULER=1` deployed): `meta_list_scheduled_content`
- Threads has **no** scheduling — plan Threads posts as drafts or via Devin-session fallback (see `schedule-meta-posts` skill)

Don't stack duplicates: check what already exists for the date/angle before drafting.

### Drafting

1. **Match the platform, not copy-paste.** FB allows longer text + link previews + events; IG captions are shorter, hashtag-forward, no clickable links in caption (use link sticker in Stories); Threads is conversational, max 500 chars, links allowed.
2. **Write in the brand voice** from the context file. Draft 2-3 variants when tone is uncertain; let the human pick.
3. **Every post needs a concrete hook** — date, place, what happens, why care. Never invent details (dates, prices, guests); if missing, ask or mark `[TODO: …]`.
4. Show drafts as plain text before publishing. Get explicit approval for live posts; scheduled posts can be queued after approval too.

### Publishing & scheduling — pick the right mechanism

| Content | Mechanism |
|---|---|
| FB Page post now | `meta_create_post` / `meta_create_photo_post` / `meta_create_video_post` / `meta_publish_page_carousel` / `meta_publish_page_reel` |
| FB Page post scheduled | same tools with `published: false` + `scheduled_publish_time` (unix seconds, 10 min – 30 days) |
| FB Page Story | `meta_publish_page_story` (now) or `meta_schedule_facebook_story` (scheduler) |
| IG photo/carousel/Reel/Story | `meta_publish_instagram_*` (now) or `meta_schedule_instagram_content` (scheduler, needs `META_SCHEDULER=1`) |
| Threads any format | `threads_publish_*` — **always immediate**; requires `THREADS_ACCESS_TOKEN` in MCP config (the FB token alone is not enough — verify with `threads_get_profile`) |

For the full scheduling reference (windows, media rules, at-most-once semantics, fallback), use the `schedule-meta-posts` skill — it is the authority on timing.

### Cross-posting rules

- **FB + IG:** same visual, but caption rewritten per platform. Never identical text.
- **Threads:** treat as a conversation — shorter, punchier, can link directly.
- **Threads → IG Stories:** any `threads_publish_*` tool accepts `share_to_ig_story: true` (+ optional `share_to_ig_story_dark_mode`) — the thread is cross-shared as a Story on the user's *linked* Instagram account (the personal link in the Threads profile, NOT necessarily the business IG). Needs the `threads_share_to_instagram` permission; fails at container creation if no IG account is linked. Useful for announcements that should hit both audiences without a second manual post.
- **Stories:** ephemeral teaser format (≤60s video for IG), no captions on FB/IG stories, use link stickers on IG.
- **Reels:** `meta_publish_page_reel` (FB) and `meta_publish_instagram_reel` (IG) can share the same video file with different captions.

### Quality checklist before publish

- [ ] Assets/IDs match `.agents/meta-context.md` — right page, right IG account
- [ ] Media URLs are **public HTTPS** and will stay reachable (IG containers are created first, then published via `meta_publish_instagram_container` after `meta_check_instagram_container` reports FINISHED)
- [ ] IG publishing limit not hit: `meta_check_instagram_publishing_limit` before batch schedules
- [ ] Caption has no `[TODO]`, no broken links, correct language(s)
- [ ] Scheduled time is in the future, correct timezone, within platform windows
- [ ] For ads-boostable posts: nothing that violates ad policies (see `meta-ads` skill)

### When tools fail

- `meta_list_pages` must be called first in each session to cache page tokens (cache is per-process — every MCP restart clears it).
- `SCHEDULER_DISABLED` → scheduler needs `META_SCHEDULER=1` on a persistent process; fall back to Devin-session scheduling, don't retry.
- `No THREADS_ACCESS_TOKEN configured` → Threads tools are unavailable until the env var is added; FB/IG work fine meanwhile.
- IG container stuck in IN_PROGRESS → wait and re-check `meta_check_instagram_container`; don't republish duplicates.
