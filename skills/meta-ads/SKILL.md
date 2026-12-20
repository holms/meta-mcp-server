---
name: meta-ads
description: Paid advertising lifecycle via the meta MCP server — account health checks, competitor research via Ad Library, campaign structure planning, PAUSED-first builds, creative upload, preview, activation after human approval, budget/rule management, A/B tests, leadgen, and performance reporting. Use when the user asks to run ads, boost a post, launch a campaign, check ad performance, manage budgets, or set up retargeting.
---

## Meta Ads — paid promotion lifecycle

### Overview

Full Marketing API access: campaigns, ad sets, ads, creatives, budgets, targeting, audiences, pixels/conversions, leadgen, catalog DPA, A/B studies. **Safety model: everything is created PAUSED; nothing spends money until the human explicitly approves activation.** Read `.agents/meta-context.md` first for ad account IDs, currency, spend caps and guardrails.

### Phase 0 — Pre-flight (always first)

Before touching anything:

1. `meta_list_ad_accounts` → confirm the right `act_*` ID, currency, account status.
2. `meta_get_ad_account` / account overview → check spend cap, billing status.
3. `meta_get_opportunity_score` (if available) → account health baseline.
4. `meta_list_pixels` → is there a pixel/dataset? Needed for conversion campaigns + retargeting.
5. Check `.agents/meta-context.md` guardrails: monthly cap, approval rules, forbidden categories.

If the account shows disabled/billing issues — stop and report, don't build.

### Phase 1 — Research (free, no spend)

- **Competitor ads:** `meta_search_ad_library` — see what competitors in the niche are running, formats, hooks, offers. Free, no login needed. Deep-dive workflow: `meta-research` skill.
- **Audience sizing:** browse the targeting taxonomy with `meta_browse_targeting_categories`, then `meta_search_targeting_interests` / `meta_search_targeting_demographics` / `meta_search_targeting_geolocations` → `meta_get_delivery_estimate` / `meta_get_reach_estimate` for realistic reach at budget levels.
- **Minimum budgets:** `meta_get_minimum_budgets` before proposing numbers.
- **Own history:** `meta_list_campaigns` + `meta_get_campaign_insights` / `meta_get_adset_insights` / `meta_get_ad_insights` on past campaigns — double down on what worked, kill what didn't.

### Phase 2 — Plan (written, before building)

Present a one-screen plan and get approval:

- **Objective** → campaign `objective` (OUTCOME_AWARENESS / ENGAGEMENT / TRAFFIC / LEADS / SALES)
- **Audience** → targeting spec (geo, age, interests from the `meta_search_targeting_*` tools)
- **Budget** → daily/lifetime in **account currency**; Meta API uses the smallest currency unit — verify against `meta_get_ad_account` currency before setting `daily_budget`/`lifetime_budget`
- **Schedule** → start/end; for event promos align with the `meta-events` arc
- **Structure** → usually 1 campaign → 1-3 ad sets (audience variants) → 1-3 ads each
- **Creative** → image/video specs, copy, CTA button

### Phase 3 — Build PAUSED

Create in order, everything `status=PAUSED` / `effective_status` check after each step:

1. `meta_create_campaign` (PAUSED)
2. `meta_create_adset` under it (PAUSED) — targeting JSON, budget, schedule, `promoted_object` if needed
3. **Creative:** `meta_upload_ad_image` (or video: `meta_start_video_upload` → `meta_upload_video_chunk` × N → `meta_finish_video_upload`), then `meta_create_ad_creative` with object_story_spec / link_data
4. `meta_create_ad` under the ad set (PAUSED)

**Before finishing:** preview every ad — `meta_get_ad_preview` + `meta_list_ad_creatives`/`meta_get_ad_creative` → show the human the rendered previews. Fix rejected creatives immediately — `meta_get_ad_errors` shows delivery/status errors.

### Phase 4 — Activate (human gate)

Only after explicit "go" / "запускай":

- `meta_update_campaign` / `meta_update_adset` / `meta_update_ad` → ACTIVE, top-down (campaign first)
- Or activate per-ad if only some should run
- Verify: `meta_get_campaign_insights` / `meta_get_adset_insights` after ~1h to confirm delivery started (spend > 0, impressions flowing)

### Phase 5 — Manage

- **Budget changes:** `meta_update_adset` daily_budget — respect learning phase (avoid edits in first 3-7 days unless necessary)
- **Auto-rules:** `meta_create_ad_rule` + `meta_list_ad_rules` / `meta_get_ad_rule` — e.g. pause if CPA > X, increase budget if ROAS > Y
- **Dayparting:** `meta_create_budget_schedule` / `meta_list_budget_schedules` for time-of-day/week budget multipliers
- **Fatigue:** watch frequency in `meta_get_ad_insights` — >3-4 on cold audiences = refresh creative (`meta_create_ad_creative` + new ad, or `meta_copy_ad`/`meta_copy_adset`/`meta_copy_campaign` then edit)
- **A/B tests:** `meta_create_ad_study` / `meta_get_ad_study` / `meta_get_ad_study_results` / `meta_update_ad_study` — check feasibility first with `meta_check_experiment_eligibility`
- **Boost instead of campaign:** for simple post boosts use `meta_boost_instagram_post` — lighter path, still PAUSED-first
- **Advantage+ migration:** `meta_migrate_campaign_to_advantage_plus` where recommended — check `meta_get_opportunity_score` suggestions first

### Phase 6 — Report

Weekly or on-demand:

- `meta_get_account_insights` / `meta_get_campaign_insights` / `meta_get_adset_insights` / `meta_get_ad_insights` — spend, impressions, clicks, results, CPM/CPC/CPA
- `meta_get_performance_trend` — is performance improving or decaying
- `meta_get_insights_anomalies` — sudden drops/spikes Meta detected
- `meta_get_auction_rankings` — are we losing auctions to competitors (quality/engagement/conversion ranking)
- `meta_get_advertiser_context` — the full funnel snapshot (impressions → clicks → LPV → results → CPA by action)
- Export or chart: `meta_generate_chart` / `meta_generate_comparison_chart` for visual reports

Deliver a short brief: spend vs. cap, top/bottom campaigns, anomalies, recommended actions — not raw tables.

### Lead generation flow

For lead campaigns (bookings, collabs, newsletter):

1. `meta_list_leadgen_forms` — see existing forms. **Note:** the MCP cannot create leadgen forms — build the form in Ads Manager UI first (questions + privacy policy URL required), then reference it.
2. Campaign with `LEAD_GENERATION` objective → leads land in the form
3. Retrieve: `meta_get_leadgen_leads` — poll periodically or on-demand
4. Follow-up is on the human (or `meta-community` skill for DM handoff)

### Retargeting & audiences

- `meta_list_custom_audiences` / `meta_get_custom_audience` — existing audiences; `meta_create_custom_audience` + `meta_upload_custom_audience_users` for uploads (email/phone hashing handled by the tool)
- `meta_create_lookalike_audience` — lookalikes from converters/engagers/customers
- `meta_list_saved_audiences` / `meta_create_saved_audience` — reuse saved targeting
- Website retargeting needs the pixel firing (`meta_list_pixels` → verify events via `meta_get_pixel_stats` / conversions)

### Catalog / DPA (merch)

If the project sells products: `meta_list_product_catalogs` → feed setup → `meta_create_product_set` → DPA campaigns. See `meta-catalog` skill for the full catalog workflow.

### Live-verified quirks (audit Dec 2026 — full list in `docs/tool-audit.md`)

- **DSA fields:** some ad accounts reject ad sets without `dsa_beneficiary`/`dsa_payor` (error 3858081). If creation fails with that error, copy the values from an existing ad set (`meta_get_adset`) and retry.
- **Budget XOR:** a campaign budget and an ad set budget can't both be set (error 1885621). Match the account's CBO/ABO structure — check `meta_get_campaign`/`meta_get_adset` on existing entities first.
- **Custom audiences:** creation is gated until someone accepts Custom Audience terms once in Ads Manager UI (error 1870090 → business.facebook.com/ads/manage/customaudiences/tos/?act=<id>). `meta_create_saved_audience` returns Graph error #3 "application does not have the capability" — if you hit it, report it; don't retry-loop.
- **Pixels:** an ad account may already have a pixel — `meta_create_pixel` then fails with 6200. Reuse the existing one (`meta_list_pixels`). `meta_delete_pixel` is broken (Graph rejects the DELETE) — removal is Events Manager UI only.
- **Ad Library:** `meta_search_ad_library` needs a separate access grant (facebook.com/ads/library/api) — see `meta-research` for the fallback.
- **Creative deletion:** `meta_delete_ad_creative` is broken (its safety check hits a removed edge). To retire a creative, archive/delete its ads instead; unattached creatives are harmless clutter.
- **`meta_get_ad_errors`** takes `entity_ids` (array) + `ad_account_id` — use it for delivery diagnostics on live ads.
- **Rate limits:** bursts of Marketing API calls hit account-level limits; the server retries with backoff — don't hammer, space out batch operations.

### Hard rules

- **PAUSED first, always.** No exceptions — even "just test $5".
- **Activation requires explicit human approval** in the conversation.
- Budget fields are in the **smallest currency unit** (cents) — verify currency from `meta_get_ad_account` before writing.
- Never create ads for special categories (housing/employment/credit/politics) without explicit human confirmation — Meta restricts these heavily.
- Log every change (what was created, budget, targeting) so it can be undone via status updates — note `meta_delete_ad_creative`/`meta_delete_pixel` are currently broken (see quirks above); prefer ARCHIVED status over deletion where possible.
- If `is_ads_mcp_enabled` is false on the account, the official Meta Ads MCP rollout hasn't reached it — our tools still work, but note it for the weekly check.
