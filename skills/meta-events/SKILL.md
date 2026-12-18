---
name: meta-events
description: Facebook Event lifecycle via the meta MCP server — create/manage events on a Page, build a promo content arc (announcement → reminders → last-call → recap), and track performance. Use when the user asks to create an event, promote an event on social, check upcoming events, or plan event-related posts.
---

## Meta Events — event lifecycle on a Page

### Overview

Events are the highest-intent content a community page can post — they drive notifications, calendar adds, and "Interested/Going" signals that feed ad targeting later. This skill covers the full arc: create → promote → track → recap. Read `.agents/meta-context.md` first for the page ID and voice.

### Use cases

- "Создай событие на странице" — concert, meetup, screening, release party
- "Запланируй промо-кампанию для события" — content arc across weeks
- "Какие события upcoming?" — audit `meta_get_page_events`
- "Подведи итоги события" — recap post + performance numbers

### Step 1 — Create the event

`meta_create_event` on the page with:

- `name`, `description`, `start_time` (ISO 8601 with timezone!), `end_time`
- `location` — venue name + address; for online events use the link in description
- Cover image — reuse the event's promo art if one exists
- Ticket/registration link goes in description + a follow-up post's CTA

**Verify before promoting:** re-fetch via `meta_get_page_events` — confirm date, time, venue display correctly. A wrong timezone on an event is the #1 embarrassment; double-check against the source data (e.g. the site's event YAML).

### Step 2 — Promo content arc

Standard arc for a single-date event (compress/stretch to fit the runway):

| Phase | Timing | Content |
|---|---|---|
| Announcement | T-14 to T-10 | Event post + pin it (`meta_create_post` with link to event or the event itself), teaser art |
| Details | T-7 | Lineup/guests/program reveal, practical info (age, price, how to get tickets) |
| Reminder | T-2 | "Завтра!" post + Story with link sticker |
| Last call | T-0 morning | Final hours, "meet at the door" logistics |
| Recap | T+1 | Photos/thanks post — feeds next event's promo |

Each phase = one FB post + optional IG/Threads variant (see `meta-content` for cross-post rules). Schedule via native FB scheduling or `meta_schedule_instagram_content` — see `schedule-meta-posts` skill.

For multi-date events (e.g. cinema screenings across a week), one event per date or one event with the date range — check what the venue/site uses and mirror it. Never merge unrelated events into one promo post.

### Step 3 — Boost the event (optional)

Events with traction (Going/Interested) are the best ad candidates — see `meta-ads` skill for the event-promo campaign recipe. Always PAUSED until the human approves spend.

### Step 4 — Track & recap

- Post-level: `meta_get_post_insights` on each promo post (reach, engagement)
- Page-level: `meta_get_page_insights` for the event week vs. baseline
- Event stats: check "Going/Interested" count via page UI or Graph event fields
- Recap post template: attendance numbers (if known), best moment photo, thanks, next-event teaser

### Rules

- Never edit event details silently — date/time/location changes need explicit human confirmation, then update + post a correction.
- Cancelled/postponed events: update the event AND post an announcement — don't just edit quietly.
- Ticket links: always link to the official source, never third-party resellers.
