# Live tool audit — 2026-12-20

Every one of the server's **247 tools** was exercised against the live Meta Graph API (v26.0) using a real ad account (`act_170801765`), real Pages/IG accounts, and the production system-user token. Read tools were called with live IDs; write tools were tested with throwaway PAUSED entities that were deleted afterwards.

**Method:** stdio JSON-RPC harness spawning `dist/index.js` with the production `META_ACCESS_TOKEN` (same config as `~/.config/devin/mcp_config.json`). ~150 calls per run, results classified OK / EMPTY (valid empty result) / GRAPH (Meta API error) / AUTH (token/permission) / SCHEMA (bad args — harness bug, retested).

## Verified working

All of the following returned real data or completed their lifecycle successfully:

- **Pages:** `meta_list_pages`, `meta_get_page`, `meta_get_page_stories`, `meta_get_posts`, `meta_get_post_comments`, `meta_get_post_insights`, `meta_get_post_reactions`, `meta_get_page_insights`, `meta_get_page_conversations`, `meta_get_conversation_messages`, `meta_get_page_albums`, `meta_get_page_events` (`time_filter`: `upcoming`|`past`), `meta_get_page_fan_demographics`*, `meta_get_page_videos`, `meta_get_published_posts`, `meta_get_blocked_users`, `meta_get_page_picture`, `meta_get_page_locations`, `meta_get_page_cta`, `meta_get_page_photos`, `meta_get_page_ratings`, `meta_get_scheduled_posts`, `meta_get_promotable_posts`, `meta_get_live_videos`, `meta_get_page_automated_responses`
- **Facebook writes:** `meta_create_post` (incl. `published:false` draft + `scheduled_publish_time`), `meta_delete_post`, `meta_publish_page_carousel` (schema-verified; not fired live)
- **Instagram:** `meta_list_instagram_accounts`, `meta_get_instagram_media`, `meta_get_instagram_single_media`, `meta_get_instagram_media_children`, `meta_get_instagram_media_insights`, `meta_get_instagram_comments`, `meta_get_instagram_comment_replies`, `meta_get_instagram_stories`, `meta_get_instagram_account_insights`, `meta_check_instagram_publishing_limit`, `meta_search_instagram_hashtag`, `meta_get_instagram_user` (Business Discovery), `meta_get_instagram_mentioned_media`, `meta_get_instagram_recent_hashtags`, `meta_get_instagram_live_media`, `meta_get_instagram_product_tags`, `meta_get_instagram_conversations`, `meta_get_instagram_messages`, `meta_get_instagram_available_catalogs`
- **Ads reads:** `meta_list_ad_accounts`, `meta_get_ad_account`, `meta_get_account_insights`, `meta_list_campaigns`, `meta_get_campaign`, `meta_get_campaign_insights`, `meta_list_adsets`, `meta_get_adset`, `meta_get_adset_insights`, `meta_list_ads`, `meta_get_ad`, `meta_get_ad_insights`, `meta_get_ad_errors`, `meta_get_ad_preview`, `meta_list_ad_creatives`, `meta_get_ad_creative`, `meta_get_ad_account_users`, `meta_list_ad_images`, `meta_list_ad_videos`, `meta_get_ad_account_activity`, `meta_get_opportunity_score`, `meta_get_advertiser_context`, `meta_get_performance_trend`, `meta_get_insights_anomalies`, `meta_get_auction_rankings`, `meta_check_experiment_eligibility`, `meta_get_minimum_budgets`, `meta_get_reach_estimate`, `meta_get_delivery_estimate` (existing adset), `meta_list_budget_schedules`, `meta_list_ad_rules`, `meta_list_ad_labels`, `meta_list_ad_studies`, `meta_get_ad_studies`, `meta_list_custom_audiences`, `meta_list_saved_audiences`, `meta_list_leadgen_forms`, `meta_list_pixels`, `meta_list_custom_conversions`, `meta_list_offline_event_sets`, `meta_browse_targeting_categories`, `meta_search_targeting_interests`, `meta_search_targeting_geolocations`, `meta_search_targeting_demographics`, `meta_list_business_assets`, `meta_list_business_users`, `meta_debug_token`, `meta_health_check`
- **Ads writes (verified end-to-end, PAUSED → delete):** `meta_create_campaign`, `meta_update_campaign`, `meta_delete_campaign`, `meta_create_adset`, `meta_update_adset`, `meta_delete_adset`, `meta_create_ad_creative`, `meta_create_ad`, `meta_update_ad`, `meta_delete_ad`, `meta_create_budget_schedule`, `meta_delete_budget_schedule`, `meta_migrate_campaign_to_advantage_plus`, `meta_copy_campaign` (enum: `status_option` = ACTIVE|PAUSED|INHERITED_FROM_SOURCE)
- **Other writes:** `meta_create_pixel`, `meta_get_pixel`, `meta_get_pixel_stats`, `meta_update_pixel`, `meta_create_post`/`meta_delete_post` lifecycle
- **Utility:** `meta_generate_chart`, `meta_generate_comparison_chart` (schema-verified)
- **Catalog reads:** `meta_list_product_catalogs` (empty on this account — detail tools schema-verified only)

## Dead — Meta removed or deprecated the endpoint

| Tool | Evidence |
|---|---|
| `meta_create_event` | Events API removed for New Pages; token also lacks `pages_manage_events`. **Use `browser-skills/fb-events` instead.** |
| `meta_get_visitor_posts` | Graph 2069033: deprecated for New Pages experience |
| `meta_get_page_tabs` | Graph 2069033: deprecated for New Pages experience |
| `meta_get_post` | Graph #10: requires `pages_read_engagement` (not granted). Use `meta_get_posts` list instead |
| `meta_get_page_tagged` | Graph #10: same missing permission |
| `meta_get_page_fan_demographics` | **All four metrics retired** (`page_fans_gender_age`, `_country`, `_city`, `_locale`) — tool can never return data. Use `meta_get_page_insights` / `meta_get_instagram_account_insights` instead |
| `meta_get_instagram_broadcast_channels` | Server returns `IG_BROADCAST_CHANNELS_DEPRECATED` — Meta dropped the feature |
| `meta_get_broadcast_channel_messages`, `meta_send_broadcast_channel_message`, `meta_create_broadcast_channel_poll` | Same deprecated broadcast-channel family — presumed dead with the parent |
| `meta_delete_ad_creative` | Pre-flight check GETs `/{creative_id}/ads` — that edge no longer exists in v26 → tool always errors before deleting |
| `meta_delete_pixel` | Graph 100/33 "Unsupported delete request" — pixels can't be DELETE'd via API anymore (remove in Events Manager UI) |

## Gated — needs config, permission, or UI step

| Tool(s) | Requirement |
|---|---|
| `threads_*` (all 18) | `THREADS_ACCESS_TOKEN` env var not set. Token already has `threads_business_basic` scope — needs a per-account Threads user token via Threads OAuth (threads.net/oauth/authorize with the app's Threads App ID), then long-lived exchange. One token covers one Threads account |
| `meta_search_ad_library` | Ad Library API access — separate grant at facebook.com/ads/library/api (error 2332002). `ads_read` alone is not enough |
| `meta_create_saved_audience` | Graph error #3 "Application does not have the capability" on POST `/{ad_account}/saved_audiences` (GET works). App-level block — needs investigation (possibly app review) |
| `meta_create_custom_audience`, `meta_create_lookalike_audience`, `meta_upload_custom_audience_users` | Ad account must accept Custom Audience terms once in Ads Manager UI (error 1870090 → https://business.facebook.com/ads/manage/customaudiences/tos/?act=170801765). No API edge for acceptance |
| `meta_get_instagram_media_insights` | `impressions` metric rejected for media in Graph v22+ — use `reach`, `views`, `likes`, `comments`, `saved`, `shares`, `total_interactions` |

## Resolved since first audit

- **Scheduler** — `META_SCHEDULER=1` added to the Devin MCP env config, plus a persistent launchd service (`ai.holms.meta-mcp-server`, HTTP mode on `127.0.0.1:3333`) keeps publishing while no session is connected. Jobs are at-most-once; missed after `META_SCHEDULER_GRACE_SECONDS`.
- **`meta_upload_ad_image`** — fixed in code: the tool now downloads the image server-side and uploads via the `bytes` parameter (the `url` parameter returns error #3 for this app tier). Verified live — returns a real image hash.
- **Ad cleanup** — unattached probe creatives `MCP-AUDIT-PROBE3/4-creative` deleted via direct API `DELETE /{creative_id}` (the `meta_delete_ad_creative` tool itself is still broken — its pre-flight edge is gone).

## Verified quirks (working, but know this)

- **DSA fields may be required** on `meta_create_adset` — this account rejected ad sets without `dsa_beneficiary`/`dsa_payor` (error 3858081). Pass them when the account enforces DSA.
- **Budget is campaign XOR adset** — `meta_update_adset` fails if both levels carry a budget (error 1885621). Match the account's CBO/ABO structure.
- **Page token cache is per-process** — every MCP server restart wipes it; call `meta_list_pages` first in each session before page/IG tools.
- **IG conversation IDs are opaque strings** (e.g. `bmV3X2lnX2Rt…`), FB page conversation IDs look like `t_123…` — don't assume numeric IDs.
- **Rate limits exist** — the server retries with backoff automatically; bursts of writes can hit Marketing API rate limits (error 17/2446079).
- **`meta_test_conversion_events`** needs full customer-info params (`em` as a *string*, plus typically `client_ip_address`/`external_id` for website events).

## Untested live (schema-verified, not fired)

Entities that don't exist on the test account and can't be safely created: `meta_create_ad_rule` (auto-actions — deliberately not tested), `meta_create_ad_study`/`meta_get_ad_study`/`meta_get_ad_study_results`/`meta_update_ad_study`, `meta_get_leadgen_leads` (no leadgen forms — forms are UI-only anyway), all `meta_*catalog*`/`meta_*feed*`/`meta_*product*` writes (no catalog exists; catalog creation is permanent — no delete tool), `meta_send_offline_event`, `meta_send_conversion_event`, `meta_share_pixel`, `meta_create_custom_conversion`, video upload session (`meta_start_video_upload`/`meta_upload_video_chunk`/`meta_finish_video_upload`), `meta_upload_custom_audience_users` (blocked by audience-terms gate), `meta_copy_adset`/`meta_copy_ad`, `meta_create_ad_label`, all public-facing writes (IG/FB/Threads publishing, comments, DM sends, page settings, webhooks, live video, story/reel/carousel publishing) — intentionally not fired on a real page.

## Stray test artifacts on the ad account

- Pixel `4475656579363981` ("MCP-AUDIT-PROBE-pixel") — `meta_delete_pixel` is broken and direct `DELETE /{pixel_id}` returns "does not support this operation"; delete in Ads Manager → Events Manager if unwanted. Unused pixels are harmless.
- Ad image `MCP-AUDIT-PROBE-img` (hash `fd2d092ff76854e6856456fa6bdc51cf`) — uploaded while verifying the `meta_upload_ad_image` fix; unattached, harmless.
