import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MetaApiClient } from "../services/api.js";
import { errorResult, truncate, truncateField, buildPaginationNote, ResponseFormatSchema } from "../services/utils.js";
import { MetaPaginatedResponse } from "../types.js";

interface ProductCatalog {
  id: string;
  name?: string;
  product_count?: number;
  vertical?: string;
  business?: { id: string; name: string };
  store_catalog_settings?: Record<string, unknown>;
}

interface Product {
  id: string;
  name?: string;
  description?: string;
  price?: string;
  currency?: string;
  availability?: string;
  image_url?: string;
  url?: string;
  brand?: string;
  category?: string;
  retailer_id?: string;
  sale_price?: string;
  condition?: string;
  inventory?: number;
}

interface ProductSet {
  id: string;
  name?: string;
  filter?: Record<string, unknown>;
  product_count?: number;
}

const CATALOG_FIELDS = "id,name,product_count,vertical,business";
const CATALOG_DETAIL_FIELDS = "id,name,product_count,vertical,business,store_catalog_settings";
const PRODUCT_LIST_FIELDS = "id,name,description,price,currency,availability,image_url,url,brand,category,retailer_id";
const PRODUCT_DETAIL_FIELDS = "id,name,description,price,currency,availability,image_url,url,brand,category,retailer_id,sale_price,condition,inventory";
const PRODUCT_SET_FIELDS = "id,name,filter,product_count";

/**
 * Meta returns error 3/1798083 for the products edge on some empty generic
 * catalogs. Avoid that unsupported edge call when the catalog already reports
 * that it contains no products. Non-empty catalogs continue to use the
 * documented /products edge.
 */
export async function fetchCatalogProducts(
  client: MetaApiClient,
  catalogId: string,
  params: Record<string, string>
): Promise<MetaPaginatedResponse<Product>> {
  const catalog = await client.get<Pick<ProductCatalog, "id" | "product_count" | "vertical">>(
    `/${catalogId}`,
    { fields: "id,product_count,vertical" }
  );

  if (catalog.product_count === 0) {
    return { data: [] };
  }

  return client.get<MetaPaginatedResponse<Product>>(`/${catalogId}/products`, params);
}

export function registerCommerceTools(server: McpServer, client: MetaApiClient): void {
  // ─── List Product Catalogs ────────────────────────────────────────────────
  server.registerTool(
    "meta_list_product_catalogs",
    {
      title: "List Product Catalogs",
      description: `Lists product catalogs for a Meta business.

Args:
  - business_id (string): The business ID
  - limit (number): Max results (1–100, default 25)

Returns catalog IDs, names, product counts, and verticals.`,
      inputSchema: z
        .object({
          business_id: z.string().describe("Business ID"),
          limit: z.number().min(1).max(100).default(25).describe("Max results (default 25)"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ business_id, limit, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<ProductCatalog>>(
          `/${business_id}/owned_product_catalogs`,
          { fields: CATALOG_FIELDS, limit: String(limit) }
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No product catalogs found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Product Catalogs (${data.data.length})`, ""];
        for (const cat of data.data) {
          lines.push(`## ${cat.name ?? "Unnamed"} (\`${cat.id}\`)`);
          if (cat.product_count != null) lines.push(`- **Products**: ${cat.product_count}`);
          if (cat.vertical) lines.push(`- **Vertical**: ${cat.vertical}`);
          if (cat.business) lines.push(`- **Business**: ${cat.business.name} (\`${cat.business.id}\`)`);
          lines.push("");
        }

        lines.push(buildPaginationNote(data.data.length, data.paging?.cursors?.after));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "product catalogs") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Product Catalog ──────────────────────────────────────────────────
  server.registerTool(
    "meta_get_product_catalog",
    {
      title: "Get Product Catalog",
      description: `Gets details for a single product catalog.

Args:
  - catalog_id (string): The catalog ID

Returns catalog name, product count, vertical, business info, and store settings.`,
      inputSchema: z
        .object({
          catalog_id: z.string().describe("Product catalog ID"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ catalog_id, response_format }) => {
      try {
        const data = await client.get<ProductCatalog>(`/${catalog_id}`, {
          fields: CATALOG_DETAIL_FIELDS,
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Product Catalog: ${data.name ?? "Unnamed"}`, ""];
        lines.push(`- **ID**: \`${data.id}\``);
        if (data.product_count != null) lines.push(`- **Products**: ${data.product_count}`);
        if (data.vertical) lines.push(`- **Vertical**: ${data.vertical}`);
        if (data.business) lines.push(`- **Business**: ${data.business.name} (\`${data.business.id}\`)`);
        if (data.store_catalog_settings) {
          lines.push(`- **Store Settings**: ${JSON.stringify(data.store_catalog_settings)}`);
        }

        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Products ────────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_products",
    {
      title: "List Products",
      description: `Lists products in a product catalog.

Args:
  - catalog_id (string): The catalog ID
  - limit (number): Max results (1–100, default 25)
  - after (string, optional): Pagination cursor
  - filter (object, optional): Filter criteria (e.g., { availability: "in stock" })

Returns product IDs, names, prices, availability, and more.`,
      inputSchema: z
        .object({
          catalog_id: z.string().describe("Product catalog ID"),
          limit: z.number().min(1).max(100).default(25).describe("Max results (default 25)"),
          after: z.string().optional().describe("Pagination cursor from previous response"),
          filter: z
            .record(z.string(), z.string())
            .optional()
            .describe('Filter criteria (e.g., { availability: "in stock" })'),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ catalog_id, limit, after, filter, response_format }) => {
      try {
        const params: Record<string, string> = {
          fields: PRODUCT_LIST_FIELDS,
          limit: String(limit),
        };
        if (after) params.after = after;
        if (filter) params.filter = JSON.stringify(filter);

        const data = await fetchCatalogProducts(client, catalog_id, params);

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No products found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Products (${data.data.length})`, ""];
        for (const p of data.data) {
          lines.push(`## ${truncateField(p.name ?? "Unnamed", 80)} (\`${p.id}\`)`);
          if (p.price) lines.push(`- **Price**: ${p.price} ${p.currency ?? ""}`);
          if (p.availability) lines.push(`- **Availability**: ${p.availability}`);
          if (p.brand) lines.push(`- **Brand**: ${p.brand}`);
          if (p.category) lines.push(`- **Category**: ${p.category}`);
          if (p.retailer_id) lines.push(`- **Retailer ID**: ${p.retailer_id}`);
          if (p.description) lines.push(`- **Description**: ${truncateField(p.description, 120)}`);
          if (p.url) lines.push(`- **URL**: ${p.url}`);
          lines.push("");
        }

        lines.push(buildPaginationNote(data.data.length, data.paging?.cursors?.after));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "products") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Product ──────────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_product",
    {
      title: "Get Product",
      description: `Gets details for a single product.

Args:
  - product_id (string): The product ID

Returns full product details including price, availability, sale price, condition, and inventory.`,
      inputSchema: z
        .object({
          product_id: z.string().describe("Product ID"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ product_id, response_format }) => {
      try {
        const data = await client.get<Product>(`/${product_id}`, {
          fields: PRODUCT_DETAIL_FIELDS,
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Product: ${data.name ?? "Unnamed"}`, ""];
        lines.push(`- **ID**: \`${data.id}\``);
        if (data.price) lines.push(`- **Price**: ${data.price} ${data.currency ?? ""}`);
        if (data.sale_price) lines.push(`- **Sale Price**: ${data.sale_price}`);
        if (data.availability) lines.push(`- **Availability**: ${data.availability}`);
        if (data.condition) lines.push(`- **Condition**: ${data.condition}`);
        if (data.inventory != null) lines.push(`- **Inventory**: ${data.inventory}`);
        if (data.brand) lines.push(`- **Brand**: ${data.brand}`);
        if (data.category) lines.push(`- **Category**: ${data.category}`);
        if (data.retailer_id) lines.push(`- **Retailer ID**: ${data.retailer_id}`);
        if (data.description) lines.push(`- **Description**: ${truncateField(data.description, 200)}`);
        if (data.url) lines.push(`- **URL**: ${data.url}`);
        if (data.image_url) lines.push(`- **Image**: ${data.image_url}`);

        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Product ───────────────────────────────────────────────────────
  server.registerTool(
    "meta_create_product",
    {
      title: "Create Product",
      description: `Adds a product to a catalog.

Args:
  - catalog_id (string): The catalog ID
  - name (string): Product name
  - description (string): Product description
  - price (number): Price in cents
  - currency (string): Currency code (default "USD")
  - availability (enum): "in stock", "out of stock", "preorder", "available for order"
  - image_url (string): Product image URL
  - url (string): Product page URL
  - brand (string, optional): Brand name
  - category (string, optional): Product category
  - retailer_id (string): Your unique product ID

Returns the created product ID.`,
      inputSchema: z
        .object({
          catalog_id: z.string().describe("Product catalog ID"),
          name: z.string().describe("Product name"),
          description: z.string().describe("Product description"),
          price: z.number().describe("Price in cents"),
          currency: z.string().default("USD").describe("Currency code (default USD)"),
          availability: z
            .enum(["in stock", "out of stock", "preorder", "available for order"])
            .describe("Product availability"),
          image_url: z.string().describe("Product image URL"),
          url: z.string().describe("Product page URL"),
          brand: z.string().optional().describe("Brand name"),
          category: z.string().optional().describe("Product category"),
          retailer_id: z.string().describe("Your unique product ID"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ catalog_id, name, description, price, currency, availability, image_url, url, brand, category, retailer_id, response_format }) => {
      try {
        const fields: Record<string, unknown> = {
          name,
          description,
          price,
          currency,
          availability,
          image_url,
          url,
          retailer_id,
        };
        if (brand) fields.brand = brand;
        if (category) fields.category = category;

        const result = await client.post<{ id: string }>(
          `/${catalog_id}/products`,
          fields
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: `Product created successfully.\n\n- **Product ID**: \`${result.id}\`\n- **Name**: ${name}\n- **Price**: ${price} ${currency}\n- **Availability**: ${availability}`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Product ───────────────────────────────────────────────────────
  server.registerTool(
    "meta_update_product",
    {
      title: "Update Product",
      description: `Updates a product's details.

Args:
  - product_id (string): The product ID
  - name, description, price, availability, image_url, url (all optional)

Returns confirmation of the update.`,
      inputSchema: z
        .object({
          product_id: z.string().describe("Product ID"),
          name: z.string().optional().describe("Product name"),
          description: z.string().optional().describe("Product description"),
          price: z.number().optional().describe("Price in cents"),
          availability: z.string().optional().describe("Product availability"),
          image_url: z.string().optional().describe("Product image URL"),
          url: z.string().optional().describe("Product page URL"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ product_id, name, description, price, availability, image_url, url, response_format }) => {
      try {
        const fields: Record<string, unknown> = {};
        if (name !== undefined) fields.name = name;
        if (description !== undefined) fields.description = description;
        if (price !== undefined) fields.price = price;
        if (availability !== undefined) fields.availability = availability;
        if (image_url !== undefined) fields.image_url = image_url;
        if (url !== undefined) fields.url = url;

        await client.post(`/${product_id}`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify({ success: true, product_id }, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: `Product \`${product_id}\` updated successfully.`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Product ───────────────────────────────────────────────────────
  server.registerTool(
    "meta_delete_product",
    {
      title: "Delete Product",
      description: `Deletes a product from a catalog.

Args:
  - product_id (string): The product ID

This action is permanent and cannot be undone.`,
      inputSchema: z
        .object({
          product_id: z.string().describe("Product ID"),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ product_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${product_id}`);

        return {
          content: [
            {
              type: "text",
              text: result.success
                ? `Product \`${product_id}\` deleted successfully.`
                : `Failed to delete product \`${product_id}\`.`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Product Sets ────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_product_sets",
    {
      title: "List Product Sets",
      description: `Lists product sets (subgroups) in a catalog.

Args:
  - catalog_id (string): The catalog ID
  - limit (number): Max results (1–100, default 25)

Returns product set IDs, names, filters, and product counts.`,
      inputSchema: z
        .object({
          catalog_id: z.string().describe("Product catalog ID"),
          limit: z.number().min(1).max(100).default(25).describe("Max results (default 25)"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ catalog_id, limit, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<ProductSet>>(
          `/${catalog_id}/product_sets`,
          { fields: PRODUCT_SET_FIELDS, limit: String(limit) }
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No product sets found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Product Sets (${data.data.length})`, ""];
        for (const ps of data.data) {
          lines.push(`## ${ps.name ?? "Unnamed"} (\`${ps.id}\`)`);
          if (ps.product_count != null) lines.push(`- **Products**: ${ps.product_count}`);
          if (ps.filter) lines.push(`- **Filter**: ${JSON.stringify(ps.filter)}`);
          lines.push("");
        }

        lines.push(buildPaginationNote(data.data.length, data.paging?.cursors?.after));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "product sets") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Product Feeds ──────────────────────────────────────────────────
  server.registerTool(
    "meta_list_product_feeds",
    {
      title: "List Product Feeds",
      description: `Lists product feeds for a catalog. Feeds are automated data sources that keep catalogs up-to-date.

Args:
  - catalog_id (string): Product catalog ID
  - limit (number): Max results (1–100, default 25)

Returns feed IDs, names, schedules, and latest upload status.`,
      inputSchema: z
        .object({
          catalog_id: z.string().describe("Product catalog ID"),
          limit: z.number().min(1).max(100).default(25),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ catalog_id, limit, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<{
          id: string;
          name?: string;
          created_time?: string;
          latest_upload?: { end_time?: string; status?: string; num_uploaded?: number; num_detected_items?: number };
          schedule?: { interval?: string; url?: string };
        }>>(`/${catalog_id}/product_feeds`, {
          fields: "id,name,created_time,latest_upload,schedule",
          limit: String(limit),
        });

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No product feeds found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Product Feeds (${data.data.length})`, ""];
        for (const feed of data.data) {
          lines.push(`## ${feed.name ?? "Unnamed"} (\`${feed.id}\`)`);
          if (feed.schedule?.interval) lines.push(`- **Schedule**: ${feed.schedule.interval}`);
          if (feed.schedule?.url) lines.push(`- **URL**: ${truncateField(feed.schedule.url, 100)}`);
          if (feed.latest_upload) {
            const u = feed.latest_upload;
            lines.push(`- **Last Upload**: ${u.status ?? "unknown"}${u.end_time ? ` (${u.end_time})` : ""}${u.num_uploaded ? ` — ${u.num_uploaded} items` : ""}`);
          }
          lines.push("");
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "product feeds") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Product Feed ─────────────────────────────────────────────────
  server.registerTool(
    "meta_create_product_feed",
    {
      title: "Create Product Feed",
      description: `Creates a new product feed for a catalog to automatically sync products from a URL.

Args:
  - catalog_id (string): Product catalog ID
  - name (string): Feed name
  - schedule_url (string): URL of the product feed file (CSV, TSV, XML)
  - schedule_interval (string): How often to fetch — HOURLY, DAILY, WEEKLY, MONTHLY

Returns the new feed ID.`,
      inputSchema: z
        .object({
          catalog_id: z.string().describe("Product catalog ID"),
          name: z.string().min(1).describe("Feed name"),
          schedule_url: z.string().url().describe("Product feed URL (CSV/TSV/XML)"),
          schedule_interval: z.enum(["HOURLY", "DAILY", "WEEKLY", "MONTHLY"]).describe("Fetch interval"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ catalog_id, name, schedule_url, schedule_interval, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(
          `/${catalog_id}/product_feeds`,
          {
            name,
            schedule: { interval: schedule_interval, url: schedule_url },
          }
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return {
          content: [{
            type: "text",
            text: `Product feed created.\n\n- **Feed ID**: \`${result.id}\`\n- **Name**: ${name}\n- **Interval**: ${schedule_interval}`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Product Catalog ──────────────────────────────────────────────
  server.registerTool(
    "meta_create_product_catalog",
    {
      title: "Create Product Catalog",
      description: `Creates a new product catalog under a Business Manager.

Args:
  - business_id (string): Business Manager ID
  - name (string): Catalog name
  - vertical (string): Catalog vertical — commerce, activities, adoptable_pets, apps_and_software, articles_and_publications, automotive_models, avatar, destinations, flights, generic, home_listings, hotels, jobs, local_service_businesses, location_based_items, media_titles, offer_items, services, offline_commerce, test_vertical, transactable_items, vehicle_offers, vehicles

Returns the new catalog ID.`,
      inputSchema: z
        .object({
          business_id: z.string().describe("Business Manager ID"),
          name: z.string().min(1).describe("Catalog name"),
          vertical: z.string().default("commerce").describe("Catalog vertical"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ business_id, name, vertical, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(
          `/${business_id}/owned_product_catalogs`,
          { name, vertical }
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Product catalog created.\n\n- **Catalog ID**: \`${result.id}\`\n- **Name**: ${name}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Product Catalog ──────────────────────────────────────────────
  server.registerTool(
    "meta_update_product_catalog",
    {
      title: "Update Product Catalog",
      description: `Updates a product catalog's name or vertical.

Args:
  - catalog_id (string): Product catalog ID
  - name (string, optional): New catalog name
  - vertical (string, optional): New vertical

At least one field is required.`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          name: z.string().min(1).optional(),
          vertical: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ catalog_id, name, vertical, response_format }) => {
      try {
        if (!name && !vertical) {
          return { content: [{ type: "text", text: "Error: provide name or vertical." }], isError: true };
        }
        const body: Record<string, unknown> = {};
        if (name) body.name = name;
        if (vertical) body.vertical = vertical;
        const result = await client.post<Record<string, unknown>>(`/${catalog_id}`, body);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Catalog \`${catalog_id}\` updated.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Product Set ──────────────────────────────────────────────────
  server.registerTool(
    "meta_create_product_set",
    {
      title: "Create Product Set",
      description: `Creates a product set (subset) in a catalog with a filter.

Args:
  - catalog_id (string): Product catalog ID
  - name (string): Product set name
  - product_filter (string): JSON filter object, e.g. {"product_type":"{\"eq\":\"SHIRT\"}"} or retailer_id/brand filters

Returns the new product set ID.`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          name: z.string().min(1),
          product_filter: z.string().describe("JSON product filter object"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ catalog_id, name, product_filter, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(
          `/${catalog_id}/product_sets`,
          { name, product_filter: JSON.parse(product_filter) }
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Product set created.\n\n- **ID**: \`${result.id}\`\n- **Name**: ${name}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Product Set ──────────────────────────────────────────────────
  server.registerTool(
    "meta_update_product_set",
    {
      title: "Update Product Set",
      description: `Updates a product set's name or filter.

Args:
  - product_set_id (string): Product set ID
  - name (string, optional): New name
  - product_filter (string, optional): JSON filter object

At least one field is required.`,
      inputSchema: z
        .object({
          product_set_id: z.string(),
          name: z.string().min(1).optional(),
          product_filter: z.string().optional().describe("JSON product filter object"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ product_set_id, name, product_filter, response_format }) => {
      try {
        if (!name && !product_filter) {
          return { content: [{ type: "text", text: "Error: provide name or product_filter." }], isError: true };
        }
        const body: Record<string, unknown> = {};
        if (name) body.name = name;
        if (product_filter) body.product_filter = JSON.parse(product_filter);
        const result = await client.post<Record<string, unknown>>(`/${product_set_id}`, body);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Product set \`${product_set_id}\` updated.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Product Set ──────────────────────────────────────────────────
  server.registerTool(
    "meta_delete_product_set",
    {
      title: "Delete Product Set",
      description: `Deletes a product set from a catalog. Products in the catalog are not affected.

Args:
  - product_set_id (string): Product set ID`,
      inputSchema: z
        .object({ product_set_id: z.string() })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ product_set_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${product_set_id}`);
        return {
          content: [{
            type: "text",
            text: result.success ? `Product set \`${product_set_id}\` deleted.` : `Failed to delete product set \`${product_set_id}\`.`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Product Feed ─────────────────────────────────────────────────
  server.registerTool(
    "meta_update_product_feed",
    {
      title: "Update Product Feed",
      description: `Updates a product feed's name or fetch schedule.

Args:
  - feed_id (string): Product feed ID
  - name (string, optional): New feed name
  - schedule_url (string, optional): New feed file URL
  - schedule_interval (string, optional): HOURLY, DAILY, WEEKLY, MONTHLY

At least one field is required.`,
      inputSchema: z
        .object({
          feed_id: z.string(),
          name: z.string().min(1).optional(),
          schedule_url: z.string().url().optional(),
          schedule_interval: z.enum(["HOURLY", "DAILY", "WEEKLY", "MONTHLY"]).optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ feed_id, name, schedule_url, schedule_interval, response_format }) => {
      try {
        if (!name && !schedule_url && !schedule_interval) {
          return { content: [{ type: "text", text: "Error: provide name, schedule_url, or schedule_interval." }], isError: true };
        }
        const body: Record<string, unknown> = {};
        if (name) body.name = name;
        if (schedule_url || schedule_interval) {
          body.schedule = {
            ...(schedule_url ? { url: schedule_url } : {}),
            ...(schedule_interval ? { interval: schedule_interval } : {}),
          };
        }
        const result = await client.post<Record<string, unknown>>(`/${feed_id}`, body);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Product feed \`${feed_id}\` updated.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Product Feed ─────────────────────────────────────────────────
  server.registerTool(
    "meta_delete_product_feed",
    {
      title: "Delete Product Feed",
      description: `Deletes a product feed. The catalog and its products are not affected.

Args:
  - feed_id (string): Product feed ID`,
      inputSchema: z
        .object({ feed_id: z.string() })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ feed_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${feed_id}`);
        return {
          content: [{
            type: "text",
            text: result.success ? `Product feed \`${feed_id}\` deleted.` : `Failed to delete product feed \`${feed_id}\`.`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Batch Catalog Items ─────────────────────────────────────────────────
  server.registerTool(
    "meta_batch_catalog_items",
    {
      title: "Batch Upload Catalog Items",
      description: `Creates, updates, or deletes product items in a catalog in one batch call (items_batch). Processing is asynchronous — returns batch handles to poll.

Args:
  - catalog_id (string): Product catalog ID
  - method (string): "CREATE", "UPDATE", or "DELETE" — applied to every item
  - items (array): Product item objects (id/retailer_id, title, description, availability, condition, price, link, image_link, brand, etc.)

Returns batch handles; items appear in the catalog after async processing.`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          method: z.enum(["CREATE", "UPDATE", "DELETE"]).default("CREATE"),
          items: z.array(z.record(z.string(), z.unknown())).min(1).max(5000),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ catalog_id, method, items, response_format }) => {
      try {
        const requests = items.map((item) => ({ method, data: item }));
        const result = await client.post<Record<string, unknown>>(`/${catalog_id}/items_batch`, {
          item_type: "PRODUCT_ITEM",
          requests,
        });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        const handles = (result.handles as string[]) ?? [];
        const errors = (result.validation_status as Array<{ errors?: Array<{ message?: string }> }>) ?? [];
        const errorCount = errors.reduce((s, v) => s + (v.errors?.length ?? 0), 0);
        return {
          content: [{
            type: "text",
            text:
              `Batch ${method} submitted for ${items.length} item${items.length === 1 ? "" : "s"} — processing is asynchronous.\n\n` +
              (handles.length ? `- **Handles**: ${handles.map((h) => `\`${h}\``).join(", ")}\n` : "") +
              (errorCount ? `- **Validation errors**: ${errorCount} — ${JSON.stringify(errors).slice(0, 500)}` : "- No synchronous validation errors."),
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Catalog Diagnostics ─────────────────────────────────────────────────
  server.registerTool(
    "meta_get_catalog_diagnostics",
    {
      title: "Get Catalog Diagnostics",
      description: `Gets catalog-level diagnostic errors and warnings affecting item quality or ad delivery (missing fields, broken images, policy issues).

Args:
  - catalog_id (string): Product catalog ID
  - severity (string, optional): Filter by severity if supported by the edge
  - limit (number): Max results (default 50)`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          severity: z.string().optional(),
          limit: z.number().int().min(1).max(200).default(50),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ catalog_id, severity, limit, response_format }) => {
      try {
        const params: Record<string, unknown> = {
          fields: "id,severity,message,error_type,affected_item_count,affected_channels",
          limit,
        };
        if (severity) params.severity = severity;
        const data = await client.get<MetaPaginatedResponse<Record<string, unknown>>>(
          `/${catalog_id}/diagnostics`,
          params
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No catalog diagnostics — catalog is clean." }] };
        }
        const lines = [`# Catalog Diagnostics (${data.data.length})`, ""];
        for (const d of data.data) {
          lines.push(`- **${d.severity ?? "?"}** ${d.message ?? d.error_type ?? JSON.stringify(d).slice(0, 200)}`);
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "catalog diagnostics") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Catalog Data Sources ────────────────────────────────────────────────
  server.registerTool(
    "meta_list_catalog_data_sources",
    {
      title: "List Catalog Data Sources",
      description: `Lists data sources connected to a product catalog — product feeds and other ingestion sources.

Args:
  - catalog_id (string): Product catalog ID`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ catalog_id, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<Record<string, unknown>>>(
          `/${catalog_id}/data_sources`,
          { fields: "id,name,upload_type,ingestion_source_type", limit: 100 }
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No data sources on this catalog." }] };
        }
        const lines = [`# Catalog Data Sources (${data.data.length})`, ""];
        for (const s of data.data) {
          lines.push(`- **${s.name ?? s.id}** (\`${s.id}\`) — ${s.upload_type ?? "?"} / ${s.ingestion_source_type ?? "?"}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Feed Rules ──────────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_feed_rules",
    {
      title: "List Feed Rules",
      description: `Lists transformation rules on a product feed (column mapping, value mapping, letter case, fallback, regex).

Args:
  - feed_id (string): Product feed ID`,
      inputSchema: z
        .object({
          feed_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ feed_id, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<Record<string, unknown>>>(
          `/${feed_id}/rules`,
          { fields: "id,attribute,rule_type,params", limit: 100 }
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No rules on this feed." }] };
        }
        const lines = [`# Feed Rules (${data.data.length})`, ""];
        for (const r of data.data) {
          const params = (r.params as Array<{ key: string; value: string }>)?.map((p) => `${p.key}=${p.value}`).join(", ") ?? "";
          lines.push(`- \`${r.id}\` — ${r.attribute} [${r.rule_type}] ${params}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_create_feed_rule",
    {
      title: "Create Feed Rule",
      description: `Creates a transformation rule on a product feed — maps or transforms attributes during ingestion without editing the source file.

Args:
  - feed_id (string): Product feed ID
  - attribute (string): Meta product attribute (e.g. description, availability, price)
  - rule_type (string): mapping_rule | value_mapping_rule | letter_case_rule | fallback_rule | regex_replace_rule
  - params (object): Rule parameters — mapping_rule: {"map_from":"source_column"}; value_mapping_rule: {"value_mappings":{"old":"new"}}; letter_case_rule: {"type":"to_lower|to_upper|capitalize_first|capitalize_all"}; fallback_rule: {"fallback_value":"..."}; regex_replace_rule: {"pattern":"...","replacement":"..."}

One rule per attribute+rule_type per feed.`,
      inputSchema: z
        .object({
          feed_id: z.string(),
          attribute: z.string().min(1),
          rule_type: z.enum(["mapping_rule", "value_mapping_rule", "letter_case_rule", "fallback_rule", "regex_replace_rule"]),
          params: z.record(z.string(), z.unknown()),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ feed_id, attribute, rule_type, params, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(`/${feed_id}/rules`, {
          attribute,
          rule_type,
          params,
        });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Feed rule created.\n\n- **Rule ID**: \`${result.id}\`\n- **Attribute**: ${attribute}\n- **Type**: ${rule_type}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_update_feed_rule",
    {
      title: "Update Feed Rule",
      description: `Updates a feed rule's params in place. Attribute and rule_type are immutable.

Args:
  - rule_id (string): Feed rule ID
  - params (object): New rule parameters (same shape as creation)`,
      inputSchema: z
        .object({
          rule_id: z.string(),
          params: z.record(z.string(), z.unknown()),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ rule_id, params, response_format }) => {
      try {
        const result = await client.post<Record<string, unknown>>(`/${rule_id}`, { params });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Feed rule \`${rule_id}\` updated.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_delete_feed_rule",
    {
      title: "Delete Feed Rule",
      description: `Deletes a transformation rule from a product feed.

Args:
  - rule_id (string): Feed rule ID`,
      inputSchema: z
        .object({ rule_id: z.string() })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ rule_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${rule_id}`);
        return {
          content: [{
            type: "text",
            text: result.success ? `Feed rule \`${rule_id}\` deleted.` : `Failed to delete feed rule \`${rule_id}\`.`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Feed Uploads ────────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_feed_uploads",
    {
      title: "List Feed Uploads",
      description: `Lists upload sessions for a product feed, newest first — status, item counts, and errors.

Args:
  - feed_id (string): Product feed ID
  - limit (number): Max results (default 25)`,
      inputSchema: z
        .object({
          feed_id: z.string(),
          limit: z.number().int().min(1).max(100).default(25),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ feed_id, limit, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<Record<string, unknown>>>(
          `/${feed_id}/uploads`,
          {
            fields: "id,end_time,start_time,status,num_uploaded,num_detected_items,num_invalid_entries",
            limit,
          }
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No uploads on this feed yet." }] };
        }
        const lines = [`# Feed Uploads (${data.data.length})`, ""];
        for (const u of data.data) {
          lines.push(
            `- \`${u.id}\` — ${u.status ?? "?"}${u.end_time ? `, ended ${u.end_time}` : ""}: ${u.num_uploaded ?? "?"} uploaded / ${u.num_detected_items ?? "?"} detected${u.num_invalid_entries ? `, ${u.num_invalid_entries} invalid` : ""}`
          );
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_trigger_feed_upload",
    {
      title: "Trigger Feed Upload",
      description: `Triggers an immediate upload on a product feed from a file URL, without waiting for the schedule.

Args:
  - feed_id (string): Product feed ID
  - file_url (string): Public URL of the feed file (CSV, TSV, XML, RSS)

Returns the upload session ID — poll with meta_list_feed_uploads.`,
      inputSchema: z
        .object({
          feed_id: z.string(),
          file_url: z.string().url(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ feed_id, file_url, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(`/${feed_id}/uploads`, { url: file_url });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Feed upload triggered.\n\n- **Upload ID**: \`${result.id}\`\n- **Source**: ${truncateField(file_url, 100)}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Product Set Products ────────────────────────────────────────────────
  server.registerTool(
    "meta_list_product_set_products",
    {
      title: "List Product Set Products",
      description: `Lists products belonging to a product set.

Args:
  - product_set_id (string): Product set ID
  - limit (number): Max results (default 25)`,
      inputSchema: z
        .object({
          product_set_id: z.string(),
          limit: z.number().int().min(1).max(100).default(25),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ product_set_id, limit, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<Product>>(
          `/${product_set_id}/products`,
          { fields: PRODUCT_LIST_FIELDS, limit }
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No products in this set." }] };
        }
        const lines = [`# Product Set Products (${data.data.length})`, ""];
        for (const p of data.data) {
          lines.push(`- **${p.name ?? p.id}** (\`${p.id}\`)${p.price ? ` — ${p.price} ${p.currency ?? ""}` : ""}`);
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "product set products") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );
  // ─── Catalog Event Sources (pixel/app ↔ catalog linking) ────────────────
  server.registerTool(
    "meta_connect_catalog_event_source",
    {
      title: "Connect Event Source to Catalog",
      description: `Links a pixel or app as an event source for a product catalog — required for dynamic ads (DPA) so Meta can match catalog items to user activity.

Args:
  - catalog_id (string): Product catalog ID
  - source_ids (string[]): Pixel or app IDs to connect`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          source_ids: z.array(z.string()).min(1),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ catalog_id, source_ids, response_format }) => {
      try {
        const result = await client.post<Record<string, unknown>>(`/${catalog_id}/external_event_sources`, {
          external_event_sources: source_ids,
        });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `# Event source connected\n\n- **Catalog**: ${catalog_id}\n- **Sources**: ${source_ids.join(", ")}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_list_catalog_event_sources",
    {
      title: "List Catalog Event Sources",
      description: `Lists pixels and apps connected as event sources to a product catalog.

Args:
  - catalog_id (string): Product catalog ID`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ catalog_id, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<{ id: string; name?: string; source_type?: string }>>(`/${catalog_id}/external_event_sources`, { limit: 100 });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No event sources connected to this catalog." }] };
        }
        const lines = [`# Event Sources for catalog ${catalog_id} (${data.data.length})`, ""];
        for (const src of data.data) {
          lines.push(`- **${src.name ?? src.id}** — id ${src.id}${src.source_type ? ` · ${src.source_type}` : ""}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_disconnect_catalog_event_source",
    {
      title: "Disconnect Event Source from Catalog",
      description: `Removes pixel/app event sources from a product catalog. Dynamic ads depending on these signals will stop matching user activity to catalog items.

Args:
  - catalog_id (string): Product catalog ID
  - source_ids (string[]): Pixel or app IDs to disconnect`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          source_ids: z.array(z.string()).min(1),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ catalog_id, source_ids, response_format }) => {
      try {
        const result = await client.delete<Record<string, unknown>>(`/${catalog_id}/external_event_sources`, undefined, {
          external_event_sources: JSON.stringify(source_ids),
        });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `# Event source disconnected\n\n- **Catalog**: ${catalog_id}\n- **Removed**: ${source_ids.join(", ")}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_get_batch_request_status",
    {
      title: "Get Catalog Batch Request Status",
      description: `Checks the status of an async catalog batch request (created by meta_batch_catalog_items) — whether items were processed, and errors for invalid rows.

Args:
  - catalog_id (string): Product catalog ID
  - handle (string): Batch handle returned by meta_batch_catalog_items
  - load_ids_of_invalid_requests (boolean, optional): Include IDs of failed items`,
      inputSchema: z
        .object({
          catalog_id: z.string(),
          handle: z.string(),
          error_priority: z.string().optional(),
          load_ids_of_invalid_requests: z.boolean().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ catalog_id, handle, error_priority, load_ids_of_invalid_requests, response_format }) => {
      try {
        const params: Record<string, unknown> = { handle };
        if (error_priority) params.error_priority = error_priority;
        if (load_ids_of_invalid_requests !== undefined) params.load_ids_of_invalid_requests = load_ids_of_invalid_requests;
        const data = await client.get<MetaPaginatedResponse<Record<string, unknown>>>(`/${catalog_id}/check_batch_request_status`, params);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        const lines = [`# Batch Request Status — ${handle}`, ""];
        if (data.data?.length) {
          for (const row of data.data) {
            lines.push(`- ${JSON.stringify(row)}`);
          }
        } else {
          lines.push("No status rows returned — the batch may still be processing.");
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "batch status") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

}
