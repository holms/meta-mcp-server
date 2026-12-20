---
name: meta-reporting
description: Recurring analytics and reporting across Facebook Pages, Instagram and Ads via the meta MCP server — weekly performance briefs, content/post analytics, audience demographics, anomaly detection, trend analysis, and chart generation. Use when the user asks for a report, weekly summary, "how is the page doing", content performance review, or wants scheduled analytics.
---

## Meta Reporting — analytics & recurring briefs

### Overview

Turn raw metrics into a short, decision-ready brief. Covers organic (page/post/IG) and paid (campaign/adset/ad) reporting, audience demographics, anomaly/trend detection, and chart generation. Read `.agents/meta-context.md` first for which assets belong to this project and what goals matter.

**Boundary with `meta-ads`:** this skill owns *recurring/cross-channel reporting*. Campaign-level ops (budget changes, creative refresh, A/B results) stay in `meta-ads` — reference its Phase 6 output rather than duplicating it.

### Cadences

- **Weekly brief** (default): last 7 days vs. previous 7 days
- **Monthly review:** last 30 days, content mix analysis, audience shifts
- **On-demand:** "how did the event post do", "check anomalies"

For true scheduling ("send me a report every Monday"), pair with a Devin scheduled session — this skill defines WHAT to report; the scheduler defines WHEN.

### Data sources

| Level | Tools |
|---|---|
| Page (organic) | `meta_get_page_insights` — reach, impressions, engagement, followers |
| Post-level | `meta_get_post_insights`, `meta_get_post_reactions`, `meta_get_posts` for the post list |
| Page audience | `meta_get_page_insights` follower metrics + `meta_get_instagram_account_insights` breakdowns — `meta_get_page_fan_demographics` is dead (all its metrics retired by Meta) |
| Instagram account | `meta_get_instagram_account_insights`, `meta_get_instagram_media_insights` per post/reel/story |
| IG audience | `meta_get_instagram_user` fields + account insights breakdowns |
| Ads account | `meta_get_account_insights` |
| Ads campaign/adset/ad | `meta_get_campaign_insights` / `meta_get_adset_insights` / `meta_get_ad_insights` |
| Ads funnel | `meta_get_advertiser_context` — impressions→clicks→LPV→results→CPA |
| Health signals | `meta_get_insights_anomalies`, `meta_get_performance_trend`, `meta_get_auction_rankings` |
| Visualization | `meta_generate_chart`, `meta_generate_comparison_chart` |

### Weekly brief template

Deliver this structure — brief, not raw tables:

```
## Meta weekly — <page name> — <date range>

### Headlines
- 3 bullets: what changed most vs last week (reach, engagement, spend)

### Organic
- Reach/impressions trend, top 3 posts (why they won), worst post
- Follower change + demographic shifts if notable
- Stories/Reels performance if used

### Paid (if ads active)
- Spend vs cap, CPM/CPC/CPA trend
- Top/bottom campaigns, anomalies flagged
- Auction ranking health

### Flags
- Anything anomalous, declining, or needing action

### Recommended actions
- 2-3 concrete next steps tied to meta-content / meta-community / meta-ads
```

### Analysis rules

- **Always compare periods** — absolute numbers mean little; WoW or MoM deltas do.
- **Top content earns explanation** — don't just list winners, say WHY (hook, format, timing, topic).
- **Anomalies first** — `meta_get_insights_anomalies` / `meta_get_performance_trend` before manual digging; Meta already flagged the spikes.
- **Demographics inform targeting** — IG account insights (`meta_get_instagram_account_insights` breakdowns) feed `meta-ads` audience decisions; note mismatches (e.g. audience skews older than target). Page-level age/gender demographics are no longer available via API (metric retired) — say "not available" rather than estimating.
- **Don't fabricate** — if a metric isn't returned, say "not available", don't estimate.
- Charts via `meta_generate_chart` when a trend is clearer visually; embed or link them in the brief.

### Event-specific reports

After an event (see `meta-events`): compare promo-period reach/engagement vs. baseline, per-post performance across the promo arc, follower spike around event date, ad spend vs. attendance if tracked.

### Audience deep-dives

- `meta_get_instagram_account_insights` — follower demographics, reach vs. impressions, profile views (the only working demographic source — page-level `page_fans_*` metrics are all retired)
- Cross-reference with `meta_get_page_insights` `page_follows`/`page_unfollows` for net growth
