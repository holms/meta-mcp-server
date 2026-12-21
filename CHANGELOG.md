# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.5.1] - 2026-12-22

### Changed

- README: new "How this compares to Meta's official Ads MCP" section —
  scope, availability, hosting, and the ads capabilities only this server
  has (checked against the official tool list), plus what only the
  official server can provide
- README rows and skills now point the six deprecated `meta_*_ad_study`
  tools (3.4.0 said five — it is six) to their `meta_*_experiment`
  replacements
- package description: tool count 242 → 256

## [3.5.0] - 2026-12-22

### Added

- Catalog deep management tail — the public-API maximum, closing the
  remaining implementable `ads_catalog_*` gap:
  - `meta_connect_catalog_event_source` / `meta_list_catalog_event_sources` /
    `meta_disconnect_catalog_event_source` — pixel/app ↔ catalog linking for
    dynamic ads
  - `meta_get_batch_request_status` — async batch processing status for
    `meta_batch_catalog_items`

## [3.4.0] - 2026-12-22

### Added

- Permissions toolset — business access management beyond the official Ads
  MCP surface (theirs is catalog-only; the public API supports ad accounts
  too, so both are covered):
  - `meta_list_asset_assigned_users` — who holds access to an ad account or
    catalog, with tasks; business auto-resolved from the asset
  - `meta_list_user_assigned_assets` — inverse view per user/system user
  - `meta_set_asset_permissions` / `meta_remove_asset_permissions` — task
    upsert and revocation (MANAGE/ADVERTISE/ANALYZE/DRAFT/AA_ANALYZE)
  - `meta_list_whatsapp_accounts` — owned + shared WABAs
- `meta_get_experiment` now renders study `results` when available;
  GEO_LIFT added to experiment types

### Changed

- The five legacy `meta_*_ad_study` tools are deprecated in favor of the
  experiments toolset (same capability, verified-against-SDK parameters,
  KPI objectives, end-now). They remain functional; removal is planned for
  the next major version.

## [3.3.0] - 2026-12-21

### Added

- Experiments toolset — split tests (A/B) and lift studies through the Ad
  Study API, closing the `ads_experiment_*` gap with the official Ads MCP:
  - `meta_create_experiment` — SPLIT_TEST or LIFT with cells (treatment
    percentages + campaign/ad set/ad entities), KPI objectives, schedule;
    resolves the owning business from the ad account automatically
  - `meta_list_experiments` — account-scoped listing
  - `meta_get_experiment` — full study details with cells and objectives
  - `meta_update_experiment` — edit name/schedule/cells, `end_now` to finish
    early while preserving results
  - `meta_delete_experiment` — cancel without preserving results

## [3.2.0] - 2026-12-21

### Changed

- `meta_get_ad_account_activity` upgraded toward parity with the official Ads
  MCP activity log: explicit field selection (actor/object/application names
  now resolve instead of "unknown"), new filters `object_id`, `user_id`, and
  `event_category` (account, ad, ad_set, audience, bid, budget, campaign, date,
  status, targeting, ad_keywords — applied client-side over paged history),
  cursor pagination via `after`, translated human-readable event labels, and
  parsed old/new change details from `extra_data`.

## [3.1.2] - 2026-12-21

### Fixed

- **Docs**: README tool counts corrected to 242 in the header, nav and quick start.

## [3.1.1] - 2026-12-21

### Fixed

- **Packaging**: npm `pkg fix` formatting corrections; first release published through the OIDC trusted-publishing pipeline (no functional changes).

## [3.1.0] - 2026-12-21

First release of the maintained continuation, published to npm as **`meta-mcp-server-next`** with the original author's blessing (Oliver keeps the archived repository and the original package; per his request the successor carries a new name and credits the original — both done). Picking up where the archived `oliverames/meta-mcp-server` left off: 242 tools, Graph API v26.0.

### Added

- **CI**: GitHub Actions workflow running build + tests on Node 20/22 for PRs and main pushes (#1).
- **Instagram insights**: `media_product_type` breakdown support on account insights (#3).
- **Page content**: `meta_publish_page_carousel` for multi-photo Facebook Page posts and `meta_get_page_stories` for reading Page stories (#9).
- **Ad copy & validation**: `meta_copy_campaign`, `meta_copy_adset`, `meta_copy_ad` (`POST /{id}/copies` with deep-copy, status, rename, and scheduling options) and `validate_only` support on the three ad-creation tools (#15).
- **HTTP transport**: opt-in Streamable HTTP mode (`MCP_TRANSPORT=http`) with bearer-token auth, `/healthz`, and DNS-rebinding protection — no new dependencies (#16).
- **Threads profile discovery**: `threads_lookup_profile` and `threads_lookup_profile_posts` — look up any public Threads profile (100+ followers) by exact username and read their posts, without that user authorizing the app. Requires `threads_profile_discovery` (advanced access needed for non-Meta accounts).
- **Threads trending topics**: `threads_get_trending_topics` (BR/JP/TW/US/VN boards) and `threads_get_trending_posts` — powered by the Threads app token composed from the new optional `THREADS_APP_ID`/`THREADS_APP_SECRET` env vars. Trending posts need advanced access for the Trending Topics feature.
- **Threads cross-sharing to Instagram Stories**: all `threads_publish_*` tools accept `share_to_ig_story` and `share_to_ig_story_dark_mode` (Meta's `crossreshare_to_ig`), cross-sharing the thread as a Story on the linked Instagram account. Requires `threads_share_to_instagram`.
- **Threads token auto-refresh**: the server refreshes the 60-day long-lived Threads token before expiry (startup + daily check, 14-day window) via `th_refresh_token` and persists it in `<state dir>/threads-token.json` — the token chain renews itself without new consent and without needing the app secret.
- **Content scheduler**: persistent scheduler (`META_SCHEDULER=1`) for content Meta cannot schedule natively — `meta_schedule_instagram_content`, `meta_schedule_facebook_story`, `meta_list_scheduled_content`, `meta_cancel_scheduled_content`. JSON job store with atomic writes, single-worker lock, at-most-once publishing semantics, and missed/uncertain job states. Publishing reuses the same Graph API flows as the interactive tools via the new shared `src/publish.ts` (#17).

### Fixed

- **Ad creation**: support current Marketing API requirements for campaign/ad set/ad creation (#2).
- **Security**: recursively strip `access_token` from `paging.next`/`previous` URLs at any depth on every API response path, and redact secrets (tokens, page tokens, sensitive keys) at the MCP output boundary — including inside error messages (#4, with credit to @Nergis101 for the original paging scrub and @adriabuenos for the redaction design; pagination-URL scrubbing approach courtesy of @bryanwhiting).
- **Auth**: skip the `op read` 1Password fallback when no `op` account or service-account token is configured (#5, ported from @bryanwhiting).
- **Commerce**: skip the `/products` edge for empty catalogs instead of failing (#6, ported from @bryanwhiting).
- **Errors**: surface Meta's `error_user_title` alongside `error_user_msg`/`blame_field_specs` in tool errors (#7, ported from @bryanwhiting).
- **Instagram stories**: poll image and video story containers until `FINISHED` before `media_publish`, and include the container ID in errors so publication can be reconciled/resumed (#10, ported from @adriabuenos).
- **Page reads**: post reactions via cached page tokens, opt-in `include_thumbnails` on page videos, and `meta_get_page_automated_responses` rewritten to `/me/messenger_profile` (#11, from @sigvardt's read audit).
- **Instagram reads**: request only supported fields for carousel children and hashtag search results (#12, from @sigvardt's read audit).
- **Ads reads**: modernized delivery-estimate fields, ad video thumbnails, local pagination for targeting categories, business-assets fields, leads/IG-account JSON envelopes, pixel stats `aggregation_window`/`top_n`, and `{data:[]}` envelopes (#13, from @sigvardt's read audit).
- **Rate limits**: bounded retries (2s/5s/10s backoff, up to 3 retries) on Meta's documented rate-limit codes, plus a clear "retry later" message once retries are exhausted (#14, from @sigvardt's read audit).
- **Graph API v26**: corrected IG insights default metrics (`reposts`), delivery-estimate field names, offline event-set edge (`customconversions`), and campaign budget-sharing/`special_ad_categories` params (#8; campaign changes courtesy of @bryanwhiting, endpoint removals confirmed via @sigvardt's findings).

### Changed

- **Graph API**: default version moved from v21.0 to **v26.0**, overridable via `META_GRAPH_API_VERSION` (`v<major>.<minor>` validated) (#8).
- **Offline conversions**: `meta_send_offline_event` now uses the Conversions API (`POST /{dataset_id}/events`) instead of the discontinued Offline Conversions API — **breaking**: `event_set_id` renamed to `dataset_id`, `upload_tag` removed, `action_source` added (default `physical_store`) (#8).
- **Broadcast channels**: `meta_get_broadcast_channel_messages` and `meta_send_broadcast_channel_message` now return a structured `IG_BROADCAST_CHANNELS_DEPRECATED` error without calling the API, matching `meta_get_instagram_broadcast_channels` (#10).

### Removed

- **`meta_get_pixel_events`**: `GET /{pixel_id}/test_events` does not exist in the Graph API (#8).
- **MCPB bundle**: the v2.0.2 desktop bundle download is discontinued; install via npm/source instead.
- **Buy Me a Coffee links**: removed from README (they pointed at the archived project).

### Credits

This continuation stands on work by the community: @Nergis101 (pagination token scrubbing), @bryanwhiting (1Password guard, empty-catalog fix, error titles, Graph API v26 campaign changes), @adriabuenos (output redaction, Page carousel/stories, story container polling, scheduler design reference), and @sigvardt (the read-tool audit behind the page/Instagram/ads read fixes and API removals). Scheduled-content persistence was designed with reference to @adriabuenos's scheduler.

[3.1.2]: https://github.com/holms/meta-mcp-server-next/releases/tag/v3.1.2
[3.1.1]: https://github.com/holms/meta-mcp-server-next/releases/tag/v3.1.1
[3.1.0]: https://github.com/holms/meta-mcp-server-next/releases/tag/v3.1.0
