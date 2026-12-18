# Meta MCP Skills

Skill bundle for [`@holms/meta-mcp-server`](https://github.com/holms/meta-mcp-server) — practical, use-case-driven workflows for managing Facebook Pages, Instagram, Threads, Meta Ads and Commerce via the MCP server's 247 tools.

These are **agent skills** (SKILL.md format) — drop them into `.devin/skills/`, `.agents/skills/`, or any skills directory your agent reads, and they activate when the matching use case comes up.

## Use case → skill

| You want to… | Skill | What it does |
|---|---|---|
| Set up the MCP for a project — discover pages/accounts, write shared context | `meta-context` | One-time setup; creates `.agents/meta-context.md` that all other skills read |
| Plan, write, schedule or cross-post content on FB/IG/Threads | `meta-content` | Content calendars, brand-voice drafts, platform-native variants, scheduling |
| Manage comments, DMs, reviews, auto-replies, spam | `meta-community` | Comment triage, DM inbox workflows, automated responses, moderation |
| Create and promote Facebook Events | `meta-events` | Event creation, promo content arc (announce→remind→recap), performance tracking |
| Run paid ads — research, launch, manage, report | `meta-ads` | PAUSED-first builds, creative upload, activation gate, budgets/rules/A-B tests/leadgen/reporting |
| Manage product catalogs, feeds, DPA | `meta-catalog` | Catalog/feed setup, feed rules, product sets, diagnostics, product CRUD |
| Get analytics — weekly briefs, content performance, demographics | `meta-reporting` | Recurring cross-channel reports, anomaly/trend detection, charts |
| Research competitors, audiences, creative hooks | `meta-research` | Ad Library teardowns, targeting exploration, auction position, own-account archaeology |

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

## Safety model

- **Nothing spends money without explicit approval** — all ads are created PAUSED and activated only on human "go".
- **Drafts before sends** — comments/DMs are drafted, approved, then sent.
- **No invented facts** — dates, prices, guests are never fabricated; missing info is asked or marked `[TODO]`.
- **Context file has no secrets** — IDs and names only, never tokens.

## Related

- `schedule-meta-posts` — deep reference for post scheduling mechanics (native FB scheduling, IG scheduler, fallbacks)
- `post-to-social` — otaku.lt-specific posting workflow
- `docs/external-skills-survey.md` — survey of external Meta skill projects worth borrowing ideas from (API vs browser-based)
