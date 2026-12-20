---
name: meta-catalog
description: Meta Commerce Catalog management via the meta MCP server — create/configure product catalogs, set up data feeds (upload/schedule), write feed rules and filters, manage product sets for DPA campaigns, diagnose feed health, and CRUD individual products. Use when the user asks about product catalogs, merchandise feeds, dynamic ads, shop integration, or fixing product sync issues.
---

## Meta Catalog — products & DPA commerce

### Overview

Meta Commerce Catalogs are the product database behind Shops, Instagram product tags and Dynamic Ads (DPA). This skill covers catalog setup, feed management, product sets, diagnostics and per-product CRUD. Read `.agents/meta-context.md` first for catalog IDs and the ad account they'll feed.

> **Audit note (Dec 2026):** reads verified live (`meta_list_product_catalogs` etc.); write tools are schema-verified but untested end-to-end — the audit account has no catalog, and catalog creation is permanent (no delete tool). Test the full flow on a throwaway catalog before relying on it in production.

### Use cases

- "Настрой каталог товаров для рекламы" — first-time catalog + feed setup
- "Товары не подтягиваются / ошибки в фиде" — diagnostics and repair
- "Сделай подборку товаров для рекламы" — product sets for DPA
- "Добавь/обнови/удали товар" — single-product CRUD

### Step 1 — Discover existing state

- `meta_list_product_catalogs` — what catalogs exist, which business owns them
- `meta_get_product_catalog` — details of a specific catalog
- `meta_list_product_feeds` / `meta_list_catalog_data_sources` — current feed configuration
- `meta_list_product_sets` — existing DPA subsets
- `meta_list_products` — sample the catalog contents (check count, fields)

### Step 2 — Create or configure a catalog

- `meta_create_product_catalog` — name + vertical (commerce etc.)
- `meta_update_product_catalog` — rename, business linkage
- **Data source options:**
  - **File feed** (most common): `meta_create_product_feed` → host the CSV/XML/TSV somewhere public → `meta_trigger_feed_upload` on a schedule
  - **Scheduled fetch:** same feed tool with `schedule` — Meta pulls your URL daily/weekly
  - **API/batch:** `meta_batch_catalog_items` for incremental updates without a full feed re-upload
- `meta_list_feed_uploads` — check upload history, success/failure per run

### Step 3 — Feed quality

- `meta_get_catalog_diagnostics` — THE tool for "why aren't products showing": missing required fields (id, title, description, availability, condition, price, link, image_link), invalid formats, disapprovals
- Common fixes: price format `12.99 USD`, image_link publicly reachable HTTPS, `availability` ∈ in stock / out of stock / preorder / available for order, `google_product_category` improves matching
- `meta_list_feed_rules` / `meta_create_feed_rule` / `meta_update_feed_rule` / `meta_delete_feed_rule` — filter/transform feed rows at ingest (e.g. exclude out-of-stock, override categories, append UTM params to links)

### Step 4 — Product sets (for DPA)

`meta_create_product_set` defines a subset by filters (brand, category, custom labels, price range) — used as `product_set_id` in DPA ad sets.

- `meta_list_product_set_products` — verify the set picks up the right items
- `meta_update_product_set` / `meta_delete_product_set` — adjust or remove

### Step 5 — Single products

- `meta_create_product` — add one-off item
- `meta_get_product` / `meta_update_product` / `meta_delete_product` — CRUD
- Prefer feed/batch for bulk changes — single-product calls don't scale and can drift from the feed source of truth

### Wiring into ads

Catalog alone does nothing — it feeds:

- **DPA campaigns:** `meta-ads` skill, SALES/catalog objective, ad set references `product_set_id` or whole catalog
- **Instagram product tags:** `meta_get_instagram_product_tags` / `meta_search_instagram_catalog_products` — tag products in IG posts (requires catalog linked to the IG business account)

### Rules

- **Feed is source of truth** — never hand-edit products that the feed manages; changes get overwritten on next upload.
- After feed changes, run `meta_get_catalog_diagnostics` before launching/refreshing ads.
- Prices in feed must match the actual shop — mispriced DPA ads get disapproved and can suspend the catalog.
- `retailer_id`/`id` must be stable — changing IDs creates duplicate products and breaks ad history.
