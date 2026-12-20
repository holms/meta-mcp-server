---
name: meta-context
description: One-time setup for the meta MCP server — discovers the user's Facebook Pages, Instagram accounts, ad accounts and pixels, then writes a shared context file (.agents/meta-context.md) that every other meta-* skill reads. Use when starting any Meta work in a project, when the context file is missing or stale, or when the user says "set up meta", "connect my page", or asks which pages/accounts the MCP can see.
---

## Meta Context — setup & shared memory

### Overview

Every `meta-*` skill in this bundle reads `.agents/meta-context.md` in the project root before doing anything. This skill creates and maintains that file. Run it once per project (or whenever assets change), then never re-ask the same questions.

### Step 1 — Discover what's accessible

Call these tools and record the results:

| Tool | Gets |
|---|---|
| `meta_health_check` | Confirms the token works at all |
| `meta_list_pages` | All FB Pages + linked IG business accounts (also caches page tokens — required before page tools work; cache is per-process, re-call after every MCP restart) |
| `meta_list_instagram_accounts` | IG professional accounts |
| `meta_list_ad_accounts` | Ad accounts (id, name, currency, status, `is_ads_mcp_enabled`) |
| `meta_list_pixels` / `meta_list_product_catalogs` | Pixels/datasets and catalogs, if ads/commerce are in scope |
| `meta_list_business_users` | People + system users with roles (optional) |
| `meta_health_check` | Reports which env tokens are configured — check `THREADS_ACCESS_TOKEN` and `META_SCHEDULER` here |

If `meta_list_pages` returns multiple pages, do NOT guess — ask the user which page(s) this project is about. Same for ad accounts: there may be several, only some relevant.

### Step 2 — Ask the human (max 3 questions at a time)

Only ask what discovery can't answer:

1. **Which assets belong to this project?** (page IDs, IG usernames, ad account IDs — confirm the mapping)
2. **What does the page promote?** Events, band/music, community, merch, services — this drives content pillars and ad objectives.
3. **Guardrails:** daily/weekly spend cap if ads are used, posting frequency the owner can sustain, anything that must never be posted (e.g. political content, competitor names).

### Step 3 — Write `.agents/meta-context.md`

Use this structure:

```markdown
# Meta context

## Assets
| Type | ID | Name | Notes |
|---|---|---|---|
| FB Page | 123… | Page Name | primary page |
| IG | @handle | Display name | linked to page |
| Ad account | act_123… | Name | currency USD, spend cap $X/day |

## Brand
- Voice: <1-2 lines — tone, language(s), signature phrases>
- Content pillars: <2-4 recurring themes>
- Never post: <list>

## Goals & guardrails
- Primary goal: <awareness / event turnout / sales / community>
- Posting cadence: <e.g. 3-4 posts/week>
- Ads: enabled/disabled, monthly cap, approval required before activation
- Timezone: <IANA tz for scheduling>

## Conventions
- Event posts always include: date, venue, link
- Image sizes, hashtag policy, cross-post rules (FB+IG same? Threads separate?)
```

### Rules

- **Never store tokens** in the context file — only IDs and names.
- If a tool errors with "page token not cached", call `meta_list_pages` again first.
- **Capability check:** `meta_health_check` shows which optional integrations are configured. Threads tools need `THREADS_ACCESS_TOKEN`; the built-in scheduler needs `META_SCHEDULER=1` on a persistent process — note both in the context file's Conventions if the project needs them.
- **Removed/dead tools** (verified live, Dec 2026 — see `docs/tool-audit.md`): event writes, visitor posts, page tabs, fan demographics, broadcast channels and pixel deletion are permanently dead and were removed from the server in v3.2. Feature gates (Threads token, Ad Library ID confirmation, custom-audience terms, saved audiences) are documented in `docs/access-setup.md`.
- Re-run this skill when the user adds a page/account or says the context is outdated — update the file, don't append duplicates.
- The file is project-local. For global defaults (e.g. "always Lithuanian + English"), note them in the Brand section.
