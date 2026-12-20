---
name: fb-events
description: Create, edit and manage Facebook Events on a Page via browser automation — used when the meta MCP server cannot (Meta removed event writes from the Graph API). Covers the Meta Business Suite / Facebook events UI flow, verification via meta_get_page_events, and handoff back to MCP skills for promotion. Use when the user asks to create an event, change event details, cancel an event, or check event status on a Facebook Page.
---

## FB Events — browser-automation workflow

### Why this exists

Meta deprecated event management via the Graph API for Pages on the New Pages experience (~Sept 2023). Verified live (Dec 2026):

- Event writes — removed from the server in v3.2; Meta killed the events API for the New Pages experience entirely (no permission exists that would restore it).
- `meta_get_page_events` — **works** (read-only). Use it to verify anything created in the UI and to audit upcoming/past events.

So: **create/edit/cancel in the browser, verify and promote via MCP.**

### Prerequisites

- A browser session authenticated as a user with **full control** of the target Page (the page's own admin — partner-shared pages work if the user has access).
- Persistent browser profile — sessions expire and 2FA may be required; don't rely on ephemeral contexts for repeated runs.
- The Page ID (from `meta_list_pages` / `.agents/meta-context.md`) to know which page's event UI to open.

### Where to create

Two UI surfaces, both work:

1. **Meta Business Suite** — `business.facebook.com/latest/events` → select the Page → "Create event". Modern UI, less cluttered, best default.
2. **Classic page events** — `facebook.com/{page-id}/events` (or Page → Events tab) → "Create event". Falls back to the older form if Business Suite misbehaves.

### Create flow (Business Suite)

1. Open the events section for the correct Page — **double-check the page switcher**; multi-page accounts default to the wrong page often.
2. Fill the form:
   - **Name** — exact event title from the source data (site YAML, poster). Never invent.
   - **Date & time** — use the venue's local timezone; the UI shows the page's timezone — verify it matches the event's actual tz (e.g. Europe/Vilnius for LT events).
   - **Location** — venue name + full address; for online events put the link in description and set location to "Online" if offered.
   - **Description** — lineup/guests/practical info; ticket link here AND plan a follow-up post with the link (event descriptions don't render links as clickable everywhere).
   - **Cover photo** — upload the event's promo art (1344×640-ish works well).
   - **Online event link / ticket URL** — if the form has a dedicated field use it.
3. Set visibility/category if offered (e.g. "Music", "Community").
4. **Publish** — then immediately verify via MCP: `meta_get_page_events` with `time_filter: "upcoming"` → confirm name, start time (timezone!), venue all render correctly.

### Edit / cancel

- Same UI: open the event → Edit (pencil) or "Delete event" / "Cancel". For postponements prefer **editing date + posting an announcement** over cancel+recreate (keeps Going/Interested and shares intact).
- After any UI change, re-verify with `meta_get_page_events`.

### Hand off to MCP

Once the event exists, everything else is API:

- Promo arc (announcement → details → reminder → last call → recap): posts via `meta_create_post` / `meta_publish_instagram_*` / `threads_publish_*` — see the `meta-events` and `meta-content` skills.
- Scheduling: `schedule-meta-posts` skill.
- Boosting: `meta-ads` skill (PAUSED-first).
- Tracking: `meta_get_post_insights`, `meta_get_page_insights`, and Going/Interested counts — the count is **not** exposed via MCP; read it in the UI or ask the human.

### Risks & rules

- **Selectors drift** — Meta redesigns Business Suite often; if a flow breaks, re-inspect the page rather than guessing selectors.
- **2FA / checkpoint** — be ready to hand off to the human; never try to bypass.
- **Wrong page** — always confirm the Page name in the UI header matches `.agents/meta-context.md` before publishing.
- **Never fabricate event details** — date, venue, lineup come from the source of truth (site data, artist confirmation), not from the model.
- **One event per real-world event** — don't merge unrelated happenings; mirror whatever ID/date structure the source data uses.
- After UI publishing, the MCP read-back (`meta_get_page_events`) is the source of truth for downstream automation — if it doesn't appear there within a few minutes, something went wrong in the UI flow.
