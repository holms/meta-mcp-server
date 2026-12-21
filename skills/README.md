# Meta MCP Skills

Skill bundle for [`meta-mcp-server-next`](https://github.com/holms/meta-mcp-server-next) — practical, use-case-driven workflows for managing Facebook Pages, Instagram, Threads, Meta Ads and Commerce via the MCP server's 242 tools.

These are **agent skills** (SKILL.md format) — drop them into `.devin/skills/`, `.agents/skills/`, or any skills directory your agent reads, and they activate when the matching use case comes up.

## Use case → skill

| You want to… | Skill | What it does |
|---|---|---|
| Set up the MCP for a project — discover pages/accounts, write shared context | `meta-context` | One-time setup; creates `.agents/meta-context.md` that all other skills read |
| Plan, write, schedule or cross-post content on FB/IG/Threads | `meta-content` | Content calendars, brand-voice drafts, platform-native variants, scheduling |
| Manage comments, DMs, reviews, auto-replies, spam | `meta-community` | Comment triage, DM inbox workflows, automated responses, moderation |
| Promote & track Facebook Events (creation is UI-only — see `browser-skills/fb-events`) | `meta-events` | Promo content arc (announce→remind→recap), event reads, performance tracking |
| Run paid ads — research, launch, manage, report | `meta-ads` | PAUSED-first builds, creative upload, activation gate, budgets/rules/A-B tests/leadgen/reporting |
| Manage product catalogs, feeds, DPA | `meta-catalog` | Catalog/feed setup, feed rules, product sets, diagnostics, product CRUD |
| Get analytics — weekly briefs, content performance, demographics | `meta-reporting` | Recurring cross-channel reports, anomaly/trend detection, charts |
| Research competitors, audiences, creative hooks | `meta-research` | Ad Library teardowns, targeting exploration, auction position, own-account archaeology |
| Schedule posts/stories — timing mechanics deep-dive | `schedule-meta-posts` | Reference for the three scheduling mechanisms, windows, media rules, scheduler deployment |

## How they fit together

```
meta-context  ← run once, writes .agents/meta-context.md
     │
     ├── meta-content     (organic posts)
     ├── meta-community   (inbox & moderation)
     ├── meta-events      (events lifecycle)
     ├── meta-research    (free research — feeds planning)
     │        │
     │        ▼
     ├── meta-ads         (paid promotion — PAUSED-first)
     │        │
     │        ▼
     ├── meta-catalog     (product feeds → DPA campaigns)
     │
     └── meta-reporting   (recurring analytics across everything)
```

Every skill reads the same context file, so the agent knows your pages, IG accounts, ad accounts, catalogs, brand voice, and spend guardrails without re-asking.

## Verified against the live API

All skills were audited against the real Graph API (Dec 2026). Dead/gated tools are documented per-skill, in **`docs/tool-audit.md`**, and the setup steps for every gated feature are in **`docs/access-setup.md`** — notably: Facebook Event *creation* is impossible via API (use `browser-skills/fb-events`), Threads needs a per-account `THREADS_ACCESS_TOKEN`, IG/Story scheduling needs `META_SCHEDULER=1` on a persistent process, and Ad Library needs personal ID confirmation.

## Browser skills

`browser-skills/` holds workflows that **can't** run through MCP and need a logged-in browser session instead (currently: Facebook Events management). Everything else — posting, scheduling, ads, comments, DMs, analytics — is fully MCP-driven.

## Safety model

- **Nothing spends money without explicit approval** — all ads are created PAUSED and activated only on human "go".
- **Drafts before sends** — comments/DMs are drafted, approved, then sent.
- **No invented facts** — dates, prices, guests are never fabricated; missing info is asked or marked `[TODO]`.
- **Context file has no secrets** — IDs and names only, never tokens.

## Related

- `docs/external-skills-survey.md` — survey of external Meta skill projects worth borrowing ideas from (API vs browser-based)
- `docs/tool-audit.md` — live verification of all tools: what works, what was removed as permanently dead, what's gated
- `docs/access-setup.md` — how to enable every gated feature (tokens, terms, Threads, Ad Library, App Review)
