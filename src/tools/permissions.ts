import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MetaApiClient } from "../services/api.js";
import { errorResult, truncate, buildPaginationNote, ResponseFormatSchema } from "../services/utils.js";
import { MetaPaginatedResponse } from "../types.js";

// Business permissions surface — who has access to a business and its assets
// (ad accounts, product catalogs) and with what tasks/roles. Official Ads MCP
// parity: ads_permission_* (catalog-only there; here ad accounts are covered
// too since the public API supports both). The official preview/confirm
// two-step is their UI plumbing — this server exposes the write directly.
//
// Public API (verified against facebook-python-business-sdk):
//   GET  /{business_id}/business_users + /system_users  (roster lives in
//   meta_list_business_users, ads.ts — predates this toolset)
//   GET  /{user}/assigned_ad_accounts, /{user}/assigned_product_catalogs
//   GET/POST/DELETE /{catalog_id|act_id}/assigned_users  (user + tasks[])

const PagerSchema = {
  limit: z.number().int().min(1).max(100).default(25),
  after: z.string().optional(),
  response_format: ResponseFormatSchema,
};

interface UserRow {
  id: string;
  name?: string;
  role?: string;
  email?: string;
  business_email?: string;
  tasks?: string[];
}

function isAdAccount(id: string): boolean {
  return id.startsWith("act_");
}

export function registerPermissionTools(server: McpServer, client: MetaApiClient): void {
  server.registerTool(
    "meta_list_asset_assigned_users",
    {
      title: "List Users Assigned to an Asset",
      description: `Who holds access to one ad account or product catalog, and with which tasks (MANAGE, ADVERTISE, ANALYZE, ...).

Args:
  - asset_id (string): Ad account ID (act_...) or product catalog ID — detected automatically
  - business_id (string, optional): Business context — auto-resolved from the asset when omitted`,
      inputSchema: z
        .object({
          asset_id: z.string().describe("act_... ad account or product catalog ID"),
          business_id: z.string().optional(),
          ...PagerSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ asset_id, business_id, limit, after, response_format }) => {
      try {
        // Meta requires the business parameter on this edge. Resolve it from
        // the asset when the caller did not pass one.
        let bizId = business_id;
        if (!bizId) {
          try {
            const asset = await client.get<{ business?: { id: string } }>(`/${asset_id}`, { fields: "business" });
            bizId = asset.business?.id;
          } catch { /* fall through — the edge error below is clearer */ }
        }
        const params: Record<string, unknown> = { limit };
        if (bizId) params.business = bizId;
        if (after) params.after = after;
        const data = await client.get<MetaPaginatedResponse<UserRow>>(`/${asset_id}/assigned_users`, params);
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No users assigned to this asset." }] };
        }
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        const kind = isAdAccount(asset_id) ? "ad account" : "catalog";
        const lines = [`# Users assigned to ${kind} ${asset_id} (${data.data.length})`, ""];
        for (const u of data.data) {
          lines.push(`- **${u.name ?? u.id}** — tasks: ${u.tasks?.length ? u.tasks.join(", ") : "none listed"} · id ${u.id}`);
        }
        const next = data.paging?.cursors?.after;
        if (next) lines.push("", buildPaginationNote(data.data.length, next));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "assigned users") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_list_user_assigned_assets",
    {
      title: "List Assets Assigned to a User",
      description: `What a user or system user can access: their assigned ad accounts and product catalogs within a business.

Args:
  - user_id (string): User or system user ID (from meta_list_business_users)
  - business_id (string): Business context (required by Meta for these lookups)`,
      inputSchema: z
        .object({
          user_id: z.string(),
          business_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ user_id, business_id, response_format }) => {
      try {
        const [accounts, catalogs] = await Promise.all([
          client.get<MetaPaginatedResponse<{ id: string; name?: string; account_status?: number }>>(`/${user_id}/assigned_ad_accounts`, { business: business_id, limit: 100 }).catch(() => ({ data: [] })),
          client.get<MetaPaginatedResponse<{ id: string; name?: string }>>(`/${user_id}/assigned_product_catalogs`, { business: business_id, limit: 100 }).catch(() => ({ data: [] })),
        ]);
        const result = {
          ad_accounts: accounts.data ?? [],
          product_catalogs: catalogs.data ?? [],
        };
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        const lines = [`# Assets assigned to user ${user_id}`, ""];
        lines.push(`**Ad accounts** (${result.ad_accounts.length}):`);
        for (const a of result.ad_accounts) lines.push(`- ${a.name ?? a.id} — id ${a.id}`);
        if (!result.ad_accounts.length) lines.push("- none");
        lines.push("", `**Product catalogs** (${result.product_catalogs.length}):`);
        for (const c of result.product_catalogs) lines.push(`- ${c.name ?? c.id} — id ${c.id}`);
        if (!result.product_catalogs.length) lines.push("- none");
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "assigned assets") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_set_asset_permissions",
    {
      title: "Set Asset Permissions for a User",
      description: `Grants or changes the tasks a user holds on one ad account or product catalog. This is an upsert: it replaces the user's task set on the asset — include every task they should keep, not only the new ones.

Args:
  - asset_id (string): Ad account ID (act_...) or product catalog ID
  - user_id (string): User or system user ID
  - tasks (string[]): For ad accounts: MANAGE, ADVERTISE, ANALYZE, DRAFT, AA_ANALYZE. For catalogs: MANAGE, ADVERTISE, AA_ANALYZE, MANAGE_AR
  - business_id (string, optional): Business context

Check current assignments first with meta_list_asset_assigned_users so existing tasks are not dropped accidentally.`,
      inputSchema: z
        .object({
          asset_id: z.string(),
          user_id: z.string(),
          tasks: z.array(z.enum(["MANAGE", "ADVERTISE", "ANALYZE", "DRAFT", "AA_ANALYZE", "MANAGE_AR"])).min(1),
          business_id: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ asset_id, user_id, tasks, business_id, response_format }) => {
      try {
        const body: Record<string, unknown> = { user: user_id, tasks };
        if (business_id) body.business = business_id;
        const result = await client.post<{ success?: boolean }>(`/${asset_id}/assigned_users`, body);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `# Permissions updated\n\n- **Asset**: ${asset_id}\n- **User**: ${user_id}\n- **Tasks**: ${tasks.join(", ")}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_remove_asset_permissions",
    {
      title: "Remove Asset Permissions",
      description: `Revokes a user's access to one ad account or product catalog entirely.

Args:
  - asset_id (string): Ad account ID (act_...) or product catalog ID
  - user_id (string): User or system user ID to remove
  - business_id (string, optional): Business context`,
      inputSchema: z
        .object({
          asset_id: z.string(),
          user_id: z.string(),
          business_id: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ asset_id, user_id, business_id, response_format }) => {
      try {
        const params: Record<string, unknown> = { user: user_id };
        if (business_id) params.business = business_id;
        const result = await client.delete<{ success?: boolean }>(`/${asset_id}/assigned_users`, undefined, params);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `# Permissions removed\n\n- **Asset**: ${asset_id}\n- **User**: ${user_id} no longer has access` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_list_whatsapp_accounts",
    {
      title: "List WhatsApp Business Accounts",
      description: `Lists WhatsApp Business accounts owned by or shared with a business. Requires the whatsapp_business_management permission — a permission error means the token lacks that scope.

Args:
  - business_id (string): Business ID`,
      inputSchema: z
        .object({
          business_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ business_id, response_format }) => {
      try {
        const [owned, clientAccounts] = await Promise.all([
          client.get<MetaPaginatedResponse<{ id: string; name?: string }>>(`/${business_id}/owned_whatsapp_business_accounts`, { limit: 100 }).catch(() => ({ data: [] })),
          client.get<MetaPaginatedResponse<{ id: string; name?: string }>>(`/${business_id}/client_whatsapp_business_accounts`, { limit: 100 }).catch(() => ({ data: [] })),
        ]);
        const result = { owned: owned.data ?? [], shared_with_business: clientAccounts.data ?? [] };
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        const lines = [`# WhatsApp Business Accounts`, ""];
        lines.push(`**Owned** (${result.owned.length}):`);
        for (const w of result.owned) lines.push(`- ${w.name ?? w.id} — id ${w.id}`);
        if (!result.owned.length) lines.push("- none");
        lines.push("", `**Shared with this business** (${result.shared_with_business.length}):`);
        for (const w of result.shared_with_business) lines.push(`- ${w.name ?? w.id} — id ${w.id}`);
        if (!result.shared_with_business.length) lines.push("- none");
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
