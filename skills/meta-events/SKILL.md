---
name: meta-events
description: Facebook Event lifecycle — promote and track events via the meta MCP server, and create/edit them via the fb-events browser skill (the Graph API can't write events). Covers the promo content arc (announcement → reminders → last-call → recap) and performance tracking. Use when the user asks to create an event, promote an event on social, check upcoming events, or plan event-related posts.
---

## Meta Events — event lifecycle on a Page

### Overview

Events are the highest-intent content a community page can post — they drive notifications, calendar adds, and "Interested/Going" signals that feed ad targeting later. This skill covers promotion and tracking via MCP; **event creation itself lives in the `fb-events` browser skill** (see below). Read `.agents/meta-context.md` first for the page ID and voice.

### ⚠️ Events can't be created via MCP — verified live

Meta removed event writes from the Graph API for Pages on the New Pages experience — no permission restores them, so the write tool was removed from the server in v3.2. Reading works fine:

| Works via MCP | Does NOT work via MCP |
|---|---|
| `meta_get_page_events` (`time_filter`: `upcoming`/`past`) | Event creation — impossible via API, use browser skill |
| All promo posts, scheduling, ads, insights | Edit/cancel event, Going/Interested counts (UI only) |

**To create/edit/cancel an event:** hand off to the **`fb-events`** skill (`browser-skills/fb-events/`) — it drives the Meta Business Suite events UI in a logged-in browser, then verifies via `meta_get_page_events`. Once the event exists, everything below is MCP.

### Step 1 — Create the event (browser skill)

Invoke `fb-events`: Business Suite → correct Page → fill name/date/time/venue/cover/ticket link → publish → verify with `meta_get_page_events`. Source of truth for details is the site's event data or artist confirmation — never invent dates, times, lineup.

**Verify before promoting:** re-fetch via `meta_get_page_events` — confirm date, time, venue display correctly. A wrong timezone on an event is the #1 embarrassment; double-check against the source data.

### Step 2 — Promo content arc

Standard arc for a single-date event (compress/stretch to fit the runway):

| Phase | Timing | Content |
|---|---|---|
| Announcement | T-14 to T-10 | Event post + pin it, teaser art |
| Details | T-7 | Lineup/guests/program reveal, practical info (age, price, how to get tickets) |
| Reminder | T-2 | "Завтра!" post + Story with link sticker |
| Last call | T-0 morning | Final hours, "meet at the door" logistics |
| Recap | T+1 | Photos/thanks post — feeds next event's promo |

Each phase = one FB post + optional IG/Threads variant (see `meta-content` for cross-post rules). Schedule via native FB scheduling or `meta_schedule_instagram_content` (needs `META_SCHEDULER=1`) — see `schedule-meta-posts` skill.

For multi-date events (e.g. cinema screenings across a week), one event per date or one event with the date range — check what the venue/site uses and mirror it. Never merge unrelated events into one promo post.

### Step 3 — Boost the event (optional)

Events with traction (Going/Interested) are the best ad candidates — see `meta-ads` skill for the event-promo campaign recipe. Always PAUSED until the human approves spend. Note: ad sets on some accounts require `dsa_beneficiary`/`dsa_payor` fields — see `docs/tool-audit.md` quirks.

### Step 4 — Track & recap

- Post-level: `meta_get_post_insights` on each promo post (reach, engagement)
- Page-level: `meta_get_page_insights` for the event week vs. baseline
- Event stats: Going/Interested counts are **UI-only** — ask the human or check Business Suite; MCP can't read them
- Recap post template: attendance numbers (if known), best moment photo, thanks, next-event teaser

### Rules

- Never edit event details silently — date/time/location changes need explicit human confirmation, then update via `fb-events` + post a correction.
- Cancelled/postponed events: update the event AND post an announcement — don't just edit quietly. Prefer editing the existing event over cancel+recreate (keeps Going/Interested).
- Ticket links: always link to the official source, never third-party resellers.
