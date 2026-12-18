# External Meta Skills Survey

What exists in the wild for driving Meta (Facebook/Instagram/Ads) from AI agents — surveyed October 2025. Useful as a source of ideas for this repo's `skills/` bundle; nothing here is vendored.

Legend: **API** = works through official APIs/MCP, **Browser** = UI automation, **Docs** = reference material only.

## Directly relevant — API/MCP based

| Project | Type | What's worth borrowing |
|---|---|---|
| [drleadflow/meta-ads-skills](https://github.com/drleadflow/meta-ads-skills) | API (Pipeboard/Graph) | **The most complete ads skill suite found** — 12 skills: ads-start, launcher, account-health, ab-test, audiences, creative-refresh, fatigue-watch, optimize, policy-check, report, research, tracking. Key ideas adopted here: shared context file (`.agents/meta-ads-context.md`), staged pipeline (Setup→Plan→Build→Launch→Run), PAUSED-by-default safety, policy-check before launch, ad-library research. |
| [sepivip/meta-ads-skill](https://github.com/sepivip/meta-ads-skill) | API (official `mcp.facebook.com/ads`) | Dense single-skill playbook: launch checklist, tool contracts, targeting recipes, troubleshooting table. Useful when the official Meta Ads MCP rollout reaches our ad accounts (`is_ads_mcp_enabled`). |
| [claudeadsoperator.com](https://claudeadsoperator.com) | API (official ads MCP) | "Meta Ads Operator" — 4 risk classes (Read/Draft/Status/Financial), weekly diagnostics cadence, guardrail patterns. The risk classification maps well onto our PAUSED-first model. |
| [hyperfx-ai/marketing-skills](https://github.com/hyperfx-ai/marketing-skills) | API (Hyper MCP) | Broader marketing collection — meta-ads skill plus adjacent channels. Worth a look for cross-channel campaign planning ideas. |

## Browser/UI-automation based — ideas only, not portable

| Project | Type | Notes |
|---|---|---|
| [hamzahamidi/social-planner-skill](https://github.com/hamzahamidi/social-planner-skill) | Browser (CLI + Playwright-style) | Real-world Meta scheduling pitfalls documented: error 1390008, caption loss, rate limits. The *problems* are real even if the *solution* isn't API. |
| [postoncehq/facebook-mcp](https://github.com/postoncehq/facebook-mcp) | Own MCP | `facebook-content-calendar` skill — content-calendar methodology (themes, cadence, batch creation). Methodology transfers; their MCP doesn't. |
| [Hao0321/claude-skill-social-post](https://github.com/Hao0321/claude-skill-social-post) | Browser (Chrome) | "Brand voice learning" — trains on the author's past posts, then auto-posts FB/IG/Threads/X. The voice-learning idea is interesting; implementation is browser-bound. |
| [Tymyopp/MazyOS-Rework](https://github.com/Tymyopp/MazyOS-Rework) | Mixed | `conectar-mcp` (MCP onboarding) + `responder-comentarios` (comment replies). Small but shows the comment-response workflow pattern. |

## Official Meta resources

- **Meta Ads MCP** (`mcp.facebook.com/ads`) — official, gated rollout. We track weekly via `is_ads_mcp_enabled` on our ad accounts. Our port covers the same surface via public Marketing API.
- **Meta for Developers docs** — Graph API reference for anything the tools don't cover.

## What we took from this survey

1. **Shared context file** pattern (`meta-context` skill) — drleadflow's best idea, generalized beyond ads.
2. **Staged pipeline** (research → plan → paused build → approve → activate → manage → report) — drleadflow's launcher flow.
3. **PAUSED-first + explicit approval gate** — universal across all serious projects.
4. **Ad Library research** as a free first step — drleadflow's meta-research.
5. **Risk classification** (Read/Draft/Status/Financial) — claudeadsoperator's framing, embedded in `meta-ads` and `meta-community`.
6. **Content-calendar methodology** — postonce's theme/cadence/batch approach, in `meta-content`.

## Gaps we identified (not covered by external projects)

- **Events lifecycle** — no external skill covers FB Event creation + promo arc; `meta-events` is original.
- **Community/DM triage** — external projects focus on ads, not inbox management; `meta-community` fills this.
- **Multi-page/multi-portfolio** — our reality (5 pages across 2 business portfolios) needs explicit asset mapping; `meta-context` handles it.
