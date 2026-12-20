---
name: meta-research
description: Market and audience research via the meta MCP server — Ad Library competitor teardowns, ad creative analysis, audience/targeting exploration, and historical ad performance review. Use when the user asks to research competitors' ads, analyze what works in a niche, size an audience before a campaign, or study ad creative/hooks — the free, no-spend research phase before any meta-ads launch.
---

## Meta Research — Ad Library, competitors & audiences

### Overview

The zero-budget research layer. Everything here is free (Ad Library needs no ad account, no spend) and produces the inputs `meta-ads` needs for Phase 1–2 planning. Read `.agents/meta-context.md` first for the niche, geo and competitors.

### Use cases

- "Что крутят конкуренты?" — Ad Library teardown
- "Какие креативы/офферы работают в нашей нише?" — pattern analysis
- "Кого таргетировать на мероприятие X?" — audience exploration
- "Почему у нас CPA вырос?" — compare our ads vs. what's winning in the auction

### 1. Ad Library teardowns

`meta_search_ad_library` — search by keyword, page name, or category; filter by country, platform (FB/IG/Threads/Audience Network), active status, media type.

> ⚠️ **Access gate (verified Dec 2026):** the Ad Library API requires a separate access grant — request it at `facebook.com/ads/library/api`. Without it the tool returns error 2332002 even though `ads_read` is granted. Check once with a small query; if gated, fall back to manually browsing the Ad Library UI in a browser and extracting the same fields.

For each competitor worth tracking:

1. Search their page name → list all active ads
2. Catalog: format (image/video/carousel/reel/collection), hook (first line/visual), offer (discount/event/lead magnet), CTA button, landing destination
3. Note **longevity** — ads running 30+ days are probably profitable (advertisers kill losers fast); ads cycling every few days = testing phase
4. Extract patterns: which angles repeat across competitors (price anchoring, urgency, social proof, behind-the-scenes)

Output format — a compact teardown table:

| Advertiser | Format | Hook/angle | Offer | CTA | Est. run time |
|---|---|---|---|---|---|

### 2. Creative & hook analysis

What to steal (legally — patterns, not copying):

- **Hooks:** first-3-seconds of video, headline formulas ("X things…", "Stop doing Y", numbers, questions)
- **Offers:** what incentive competitors lead with (early-bird, bundle, free X)
- **Formats:** which get reused (UGC-style > polished for community pages)
- **CTAs:** which button/text combos appear most

Cross-check against our own winners: `meta_get_ad_insights` sorted by CTR/CPA — does our best creative match the niche pattern or beat it?

### 3. Audience exploration

Before proposing targeting in `meta-ads`:

- `meta_browse_targeting_categories` — walk the taxonomy (interests, behaviors, demographics)
- `meta_search_targeting_interests` — find interest IDs by keyword (e.g. "anime", "live music", "craft beer") — returns sizes
- `meta_search_targeting_demographics` — age/gender/education breakdowns
- `meta_search_targeting_geolocations` — geo targeting keys (countries, regions, cities, radius)
- `meta_get_delivery_estimate` / `meta_get_reach_estimate` — realistic reach at budget levels; prevents proposing $5/day campaigns that can't exit learning
- `meta_get_minimum_budgets` — floor numbers per placement/objective

Deliverable: 2-3 audience options with estimated reach + suggested test budget.

### 4. Threads profile discovery & trends

Free competitive/creator research on Threads — no ad account needed:

- `threads_lookup_profile` / `threads_lookup_profile_posts` — any **public** Threads profile by exact username: follower count, 7-day engagement (likes/quotes/reposts), recent posts. Platform limits: 100+ followers required, 1,000 lookups/24h; until advanced access is approved only official Meta accounts (@meta, @threads, @instagram, @facebook) resolve — treat a permissions error on other usernames as "not yet unlocked", not a bug. Use for: sizing up creators before collabs, tracking competitor brand accounts, seeing what content formats earn quotes/reposts in the niche.
- `threads_get_trending_topics` — current trending board per country (**only BR/JP/TW/US/VN exist** — there is no Lithuanian or global board; US is the default useful proxy). Uses the Threads **app** token, so `THREADS_APP_ID` + `THREADS_APP_SECRET` must be in the MCP config. Refresh at most hourly — the board doesn't change faster.
- `threads_get_trending_posts` — top/recent posts for a `trend_id` (needs advanced access for the Trending Topics feature; basic access gets a permissions error). Use for: what angles/phrasing the winning posts on a trend use, before drafting our own take in `meta-content`.

### 5. Auction & competitive position

For live campaigns (see also `meta-ads` Phase 6):

- `meta_get_auction_rankings` — our quality/engagement/conversion ranking vs. competitors in the same auctions
- Low ranking + decent creative = audience/offer problem; low ranking + weak creative = creative problem
- `meta_get_insights_anomalies` — did a competitor's surge coincide with our drop?

### 6. Own-account archaeology

- `meta_list_campaigns` → historical campaigns sorted by performance
- `meta_get_ad_studies` / `meta_get_ad_study_results` — what past A/B tests proved
- `meta_list_ad_creatives` — the creative library; identify the winners worth re-running and the losers to avoid

### Rules

- **Ad Library is public but respect it** — research patterns, don't scrape or republish competitor creatives.
- **Estimates are estimates** — delivery/reach numbers are directional, not guarantees; say so.
- **Interest targeting is deprecated-ish** — Meta pushes Advantage+ audience; use detailed targeting for research, but flag that broad/Advantage+ often outperforms narrow stacks.
- Feed findings into `.agents/meta-context.md` (competitor list, proven hooks, audience notes) so `meta-ads` and `meta-content` can reuse them.
