# Browser skills

Workflows that **cannot be done through the meta MCP server** — they require a real browser session (logged-in Facebook/Meta Business Suite UI) driven by browser automation (Playwright, Devin browser tools, etc.).

Why these live separately from `skills/`: every skill in `skills/` works purely through MCP tools. Anything that needs UI automation goes here so the boundary stays honest — check `docs/tool-audit.md` for exactly which tools are dead, gated, or broken and why.

| Skill | Covers | Why not MCP |
|---|---|---|
| `fb-events` | Create/edit/cancel Facebook Events, manage Going/Interested | Meta removed event management from the Graph API for New Pages; `meta_create_event` fails and the token lacks `pages_manage_events`. Reading events still works via MCP (`meta_get_page_events`). |

When a browser skill finishes a UI step, hand back to the MCP skills for everything else — promo posts, scheduling, ads, reporting all stay on the API path.
