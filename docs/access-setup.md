# Access setup — enabling gated Meta API features

Several tools need one-time setup outside the API: permission grants, terms acceptance, or identity confirmation. This guide covers each gate, why it exists, and the exact steps. Verified December 2026 against a production Business portfolio.

## Quick matrix

| Feature | Gate | Effort | Where |
|---|---|---|---|
| Page/IG/ads basics (most tools) | System user token with the right scopes | 15 min, once | Business Settings |
| Custom + lookalike audiences | Accept Custom Audience Terms | 1 click, once per ad account | Ads Manager UI |
| Threads tools | Threads use case + tester + long-lived token | ~20 min per Threads account | Dev portal + threads.com |
| Instagram/Story scheduling | `META_SCHEDULER=1` + persistent process | config only | your deployment |
| Ad Library search | Personal ID confirmation | days (Meta review) | facebook.com/ID |
| Saved audiences | `ads_management` advanced access | App Review | Dev portal |

## 1. System user token scopes (fixes most "missing permission" errors)

Many read/write failures are simply missing scopes on the token. The system user token is generated in **Business Settings → Users → System users → `<your user>` → Generate token**, scoped to your app.

Worth knowing:

- The permission list is fixed by the app's **use cases** — permissions that belong to configured use cases are pre-selected and locked. If a permission is missing from the picker entirely, check the app's use cases in the developer portal first.
- **`pages_read_engagement` and `pages_read_user_content`** are required for reading posts, comments and tagged content. They were not historically pre-selected — regenerate the token if yours lacks them (`debug_token` shows the scopes).
- Generating a token is a sensitive operation: Meta may require **SMS verification to a phone number on your personal Facebook account** (Accounts Center → Personal details → Contact info). If the number there is wrong or unreachable, fix it in Accounts Center first — the business verification phone is a different thing and is not used here.
- Choose expiration deliberately: `Never` removes renewal maintenance; 60 days is Meta's recommendation. A non-expiring token in a env var or secret store is a real credential — treat it accordingly.
- Reading a post object directly (`/{post_id}`) only works with a **page access token**, even when the system user token has `pages_read_engagement` — the server handles this internally by deriving page tokens from `meta_list_pages`.

## 2. Custom Audience Terms (custom + lookalike audiences)

`meta_create_custom_audience`, `meta_create_lookalike_audience` and `meta_upload_custom_audience_users` fail with error subcode **1870090** until someone accepts the terms once per ad account:

```
https://business.facebook.com/ads/manage/customaudiences/tos/?act=<AD_ACCOUNT_ID>
```

Open it logged in as a business admin, click accept. No API edge exists for acceptance. Takes effect immediately — no token regeneration needed.

## 3. Threads tools

Threads tools need `THREADS_ACCESS_TOKEN` — a **Threads user token** (graph.threads.net does not accept Facebook tokens, even ones carrying `threads_business_basic`). One token covers exactly one Threads account. Setup:

1. The Threads profile must **exist** — it is separate from the Instagram account. **Warning — the web signup trap (verified December 2026):** threads.com login resolves identity through the shared Accounts Center, not the Instagram session. If you already have a personal Threads profile and the brand Instagram shares your Accounts Center, "Continue with Instagram `<brand>`" silently opens your *personal* Threads profile instead — even after logging out, even in a clean browser. The reliable path is the **Threads mobile app** on a phone where the brand account is logged into the Instagram app: profile icon → username at the top → **Add profile** → pick the brand Instagram → create a **public** profile.
2. Dev portal → your app → Use cases → **Add use cases → "Access the Threads API"**.
3. In the use case **Settings** tab you'll find the Threads app ID/secret and a **User Token Generator**: "generate long-lived access tokens for Threads Testers of this app".
4. App roles → **Add People → Threads Tester** → enter the Threads username. The account must be **public** (verify in the Threads app: profile → menu → Privacy → "Private profile" OFF — web settings at `threads.com/settings/privacy` also show it), and the invite must be accepted in that account's Threads settings (the mobile app again — profile → settings → Website permissions → Invites).
5. Now the token. **Warning — the User Token Generator is broken in practice (verified December 2026):** clicking "Generate Access Token" either dies with a generic "Sorry, something went wrong" or runs the consent flow and then fails at the final exchange, because its own callback `https://developers.facebook.com/threads/token_generator/oauth/` fails redirect_uri validation at the token-exchange step (OAuth error 191) — and Meta's validator will not accept that URL in your app's redirect whitelist. Use the manual OAuth flow below instead — it takes ~5 minutes once the tester invite is accepted.

**Manual token flow (the one that works):**

1. Use case Settings → **Redirect Callback URLs**: add a **real HTTPS URL you control** (e.g. `https://your-domain/`), then Save. Gotchas, all verified:
   - The field is a **chip-input** — typing is not enough. Type the URL, wait for the suggestion dropdown, press **Enter** (or click the suggestion) so it becomes a chip, *then* Save. Verify by reloading the page — unsaved chips silently vanish.
   - **`localhost` does not work.** The UI accepts `https://localhost/` and it persists, but the token exchange rejects it with OAuth error 191 even when it matches exactly — Meta's server-side validator effectively requires a real domain. This cost us hours; don't repeat it.
   - Copy the final value exactly — exact string match is required at both the authorize and the exchange step.
2. Log into threads.com in a browser **as the target Threads account** (check the profile link in the nav — the Accounts Center trap from step 1 applies here too).
3. Open: `https://threads.net/oauth/authorize?client_id=<THREADS_APP_ID>&redirect_uri=<URL-encoded redirect URL>&scope=threads_basic,threads_content_publish,threads_manage_insights,threads_manage_replies,threads_read_replies&response_type=code`
4. Click **Continue As `<account>`**. The browser redirects to `<redirect>/?code=...` — if nothing listens there the page errors, which is fine; the code is in the address bar.
5. Exchange the code (single-use, ~10 min lifetime): `POST https://graph.threads.net/oauth/access_token` with `client_id`, `client_secret` (Threads app secret from use case Settings — revealing it requires your Facebook password), `grant_type=authorization_code`, the **exact same** `redirect_uri`, and the `code`.
6. Exchange the short-lived token for a 60-day one: `GET https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=<secret>&access_token=<short-lived>`.
7. Set the result as `THREADS_ACCESS_TOKEN`. Verify with `GET https://graph.threads.net/v1.0/me?fields=id,username`.

Notes:

- Long-lived Threads tokens last 60 days. **The server refreshes them automatically**: on startup and daily it refreshes via `GET /refresh_access_token?grant_type=th_refresh_token` when under 14 days remain and persists the new token in `<META_SCHEDULER_DIR or ~/.local/state/meta-mcp-server>/threads-token.json` — the chain renews itself indefinitely with no new consent and no app secret (the refresh grant is self-authorizing). Caveat: refresh only works while the old token is still valid, so don't let it expire before the first server run with the token configured. Gotcha: `th_exchange_token` on `/access_token` is only for the initial short-lived → long-lived exchange — using it for refresh fails with error 452.

- Extra permissions beyond the basic five and what they unlock in this server: `threads_delete` (delete posts), `threads_keyword_search` (search), `threads_manage_mentions` (mentions), `threads_location_tagging` (`location_id` on publish), `threads_profile_discovery` (`threads_lookup_profile*` — any public profile), `threads_share_to_instagram` (`share_to_ig_story` on publish), plus the **Threads Trending Topics** feature (`threads_get_trending_*` — also needs `THREADS_APP_ID`/`THREADS_APP_SECRET` env vars because trending endpoints take the app token, not the user token). When re-authorizing, add scopes to the OAuth URL's `scope` parameter comma-separated; new scopes are granted without re-accepting tester invites.
- Only Threads accounts whose user can accept the tester invite are usable — for brand accounts you need login access to that Instagram/Threads identity.
- The token carries the scopes requested at authorize time — include every scope you'll need (see step 3); regenerating later means redoing the consent. The full scope set for all `threads_*` tools: `threads_basic,threads_content_publish,threads_manage_insights,threads_manage_replies,threads_read_replies,threads_delete,threads_keyword_search,threads_manage_mentions,threads_profile_discovery,threads_location_tagging,threads_share_to_instagram`.

## 4. Scheduling Instagram posts and Stories (`META_SCHEDULER=1`)

Meta has no native API scheduling for Instagram content or Facebook Stories. The server ships a persistent scheduler for those (FB feed posts schedule natively without it).

- The scheduler runs in whichever server process has `META_SCHEDULER=1` — but a stdio server exits when the MCP client disconnects, so queued jobs would never publish.
- Run a **persistent** instance alongside: `META_SCHEDULER=1 MCP_TRANSPORT=http MCP_HTTP_TOKEN=<32+ chars> node dist/index.js` (a launchd/systemd service works well). Jobs live in `META_SCHEDULER_DIR` (default `~/.local/state/meta-mcp-server`) and are shared across processes; a worker lock ensures only one process publishes.
- Sessions over stdio can also have `META_SCHEDULER=1` so the scheduling tools are available interactively — jobs land in the same directory and the persistent process publishes them.
- At-most-once semantics: if no process is alive at the scheduled time, the job becomes `missed` after `META_SCHEDULER_GRACE_SECONDS` (default 1h).

## 5. Ad Library API (`meta_search_ad_library`)

Requires error-2332002-level access beyond `ads_read`:

1. **Confirm your identity** at `https://www.facebook.com/ID`. Facebook re-prompts for your password even to view this page. When asked for a reason, pick **"Running ads about social issues, elections or politics"** — you don't need to actually run such ads; that is simply the verification flow that includes Ad Library access.
2. Requirements: **two-factor authentication enabled** on your personal Facebook account, a **government-issued ID** upload (passport, national ID, or driver's licence), country-of-residence confirmation, sometimes SMS verification. Approval usually takes **1–3 business days** (occasionally minutes). Status is visible at the same `facebook.com/ID` page.
3. **The Ad Library API rejects system user tokens** (error 2332002 regardless of permissions — confirmed against Meta community reports and live tests). It requires a **user access token** belonging to the identity-verified person. Generate one after your identity is approved:
   - Easiest path (verified December 2026): open the [Access Token Tool](https://developers.facebook.com/tools/accesstoken/) — the user token it lists for your app is **non-expiring** and already carries the permissions granted in the current App Review submission. Copy it.
   - Alternative: [Graph API Explorer](https://developers.facebook.com/tools/explorer/) → your app → User Token → add `ads_read` → Generate — but those tokens are short-lived (hours), so prefer the Access Token Tool.
   - Set it as **`META_AD_LIBRARY_TOKEN`** in the MCP env config. The server uses it for `/ads_archive` only; everything else stays on the system user token.
   - Non-expiring user tokens can still be invalidated by a password change or Meta security events — if `meta_search_ad_library` suddenly fails with a token error, grab a fresh one from the same tool. (If `META_ACCESS_TOKEN` itself is a user token in your setup, the fallback already covers this and no separate variable is needed.)
4. Coverage: EU/UK/Brazil ads from the past year become searchable regardless of topic; elsewhere the library covers social-issue/election/political ads only.

Worth it for EU/Brazil/UK competitor research: all ads delivered there in the past year are searchable regardless of topic. Outside those regions, only social-issue/election/political ads are covered — for general competitor snooping elsewhere, use the manual [Ad Library](https://facebook.com/ads/library) website instead.

## 6. Saved audiences (`meta_create_saved_audience`)

POST to `/{ad_account}/saved_audiences` returns Graph error #3 "application does not have the capability" for apps on standard/development access. Reading (`meta_list_saved_audiences`) works. The likely resolution is **Advanced Access for `ads_management`** via App Review — if you need this, submit the permission for review in the developer portal. Workaround meanwhile: pass targeting specs inline at ad set creation (they're just JSON).

## 7. Page Public Content Access (PPCA) — reading OTHER pages' public data

Needed only for reading public content of pages you **don't manage** — e.g. the `attachments` field on tagged posts (authored by others), the Pages Search API, competitor page posts. Your own pages' data needs only `pages_read_engagement`/`pages_read_user_content`, which the token setup above covers — most users never need PPCA.

Facts to know before applying:

- PPCA is a **feature**, not a permission — granted only through **App Review** (developer portal → your app → App Review → Permissions and features → search "Page Public Content Access" → Request). Unlike most features, it is **not** auto-active for your own app's admins/developers — approval is the only way.
- The submission requires a **screencast video** showing how a user logs in and how the app uses the data, plus written answers and often test-user credentials.
- **Allowed usage is narrow**: "analyze and/or display posts and engagement on Pages" — competitive analysis, benchmarking, aggregated/anonymized reporting. Using it to merely mirror content gets rejected ("PPCA not needed based on your submission details" is a common rejection).
- Community reports say approval is difficult even for legitimate use cases; expect iterations. For competitor research, the **Ad Library API** (section 5) covers ads and is far easier to obtain — PPCA is only worth it for organic-content analysis.

## 8. App Review / access tiers — the umbrella fix

Several remaining limits trace to the app's access tier. In the developer portal:

- **App Review → Permissions and features** shows each permission's access level. "Ready for testing" = standard access, which works only for businesses that own the app. Managing assets owned by *other* businesses (e.g. client pages shared as partner assets works differently) may require advanced access.
- The **Marketing API Access Tier** (development → standard) upgrades rate limits and some capabilities; it's requested through App Review as well.
- `meta-devtools` MCP server (`devtools_app_review`, `devtools_marketing_api_diagnostics`) can inspect all of this programmatically — use it before guessing.

## Permanently dead — no setup will help

Removed from the server in v3.2 because Meta killed the underlying features for everyone:

- **Facebook event writes** (`meta_create_event`) — New Pages experience has no event API. Use `browser-skills/fb-events` (browser automation) for creation; reading still works via `meta_get_page_events`.
- **Visitor posts / page tabs** (`meta_get_visitor_posts`, `meta_get_page_tabs`) — error 200/2069033 "feature not available for the new Pages experience".
- **Page fan demographics** — all metrics retired (see Meta's deprecated-metrics documentation for replacement insights endpoints).
- **Instagram broadcast channels** (4 tools) — feature deprecated by Meta.
- **Pixel deletion** (`meta_delete_pixel`) — pixels/datasets cannot be deleted at all, even in the Events Manager UI (confirmed against Meta documentation, 2026). Best practice: rename unused pixels (e.g. `zz-unused-…`) and remove access shares.
