import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MetaApiClient } from "../services/api.js";
import { errorResult, truncate, truncateField, formatNumber, formatDate, formatBudget, buildPaginationNote, ResponseFormatSchema, jsonDataResult } from "../services/utils.js";
import { AD_ACCOUNT_FIELDS, CAMPAIGN_FIELDS, ADSET_FIELDS, AD_FIELDS, CREATIVE_FIELDS } from "../constants.js";
import { AdAccount, Campaign, AdSet, Ad, AdCreative, MetaPaginatedResponse } from "../types.js";

type CustomConversionRecord = {
  id: string;
  name: string;
  pixel?: { id: string };
  custom_event_type?: string;
  rule?: string | Record<string, unknown>;
  creation_time?: string;
};

function parseCustomConversionRules(
  data: MetaPaginatedResponse<CustomConversionRecord>
): MetaPaginatedResponse<CustomConversionRecord> {
  return {
    ...data,
    data: data.data.map((conversion) => {
      if (typeof conversion.rule !== "string") return conversion;
      try {
        return { ...conversion, rule: JSON.parse(conversion.rule) as Record<string, unknown> };
      } catch {
        return conversion;
      }
    }),
  };
}

function isSystemGeneratedAdLabel(label: { name?: string }): boolean {
  return label.name?.startsWith("placement_asset_") ?? false;
}

type AdVideoThumbnail = {
  uri?: string;
  width?: number;
  height?: number;
  scale?: number;
  is_preferred?: boolean;
};

type AdVideoThumbnails =
  | AdVideoThumbnail[]
  | ({ data?: AdVideoThumbnail[] } & Record<string, unknown>);

type AdVideoRecord = {
  id: string;
  title?: string;
  length?: number;
  created_time?: string;
  permalink_url?: string;
  thumbnails?: AdVideoThumbnails;
};

type TargetingCategoryRecord = {
  id: string;
  name: string;
  type?: string;
  path?: string[];
  audience_size?: number;
  description?: string;
};

const LOCAL_TARGETING_CURSOR_PREFIX = "local-targeting-offset:";

function preferredFirst(thumbnails: AdVideoThumbnail[], limit: number): AdVideoThumbnail[] {
  const preferred = thumbnails.filter((thumbnail) => thumbnail.is_preferred);
  const fallback = thumbnails.filter((thumbnail) => !thumbnail.is_preferred);
  return [...preferred, ...fallback].slice(0, limit);
}

function trimAdVideoThumbnails(
  response: MetaPaginatedResponse<AdVideoRecord>,
  thumbnailsLimit: number
): MetaPaginatedResponse<AdVideoRecord> {
  if (thumbnailsLimit <= 0 || !response.data?.length) return response;

  return {
    ...response,
    data: response.data.map((video) => {
      const thumbnails = video.thumbnails;
      if (Array.isArray(thumbnails)) {
        return { ...video, thumbnails: preferredFirst(thumbnails, thumbnailsLimit) };
      }

      if (thumbnails && Array.isArray(thumbnails.data)) {
        return {
          ...video,
          thumbnails: {
            ...thumbnails,
            data: preferredFirst(thumbnails.data, thumbnailsLimit),
          },
        };
      }

      return video;
    }),
  };
}

function parseLocalTargetingCursor(after: string | undefined): number | null {
  if (!after?.startsWith(LOCAL_TARGETING_CURSOR_PREFIX)) return null;

  const parsed = Number.parseInt(after.slice(LOCAL_TARGETING_CURSOR_PREFIX.length), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function paginateTargetingCategories(
  response: MetaPaginatedResponse<TargetingCategoryRecord>,
  limit: number,
  after: string | undefined
): MetaPaginatedResponse<TargetingCategoryRecord> {
  const data = response.data ?? [];
  const offset = parseLocalTargetingCursor(after) ?? 0;
  const pagedData = data.slice(offset, offset + limit);
  const nextOffset = offset + limit;

  if (data.length <= limit && offset === 0) {
    return { ...response, data: pagedData };
  }

  const nextCursor = nextOffset < data.length
    ? `${LOCAL_TARGETING_CURSOR_PREFIX}${nextOffset}`
    : response.paging?.cursors?.after;

  return {
    ...response,
    data: pagedData,
    paging: {
      ...response.paging,
      cursors: {
        ...response.paging?.cursors,
        ...(nextCursor ? { after: nextCursor } : {}),
      },
    },
  };
}

type CopyResponse = {
  id?: string;
  copied_campaign_id?: string;
  copied_adset_id?: string;
  copied_ad_id?: string;
  ad_object_ids?: unknown;
} & Record<string, unknown>;

const CopyRenameOptionsSchema = z
  .object({
    rename_strategy: z.enum(["DEEP_RENAME", "ONLY_TOP_LEVEL_RENAME", "NO_RENAME"]),
    rename_prefix: z.string().optional(),
    rename_suffix: z.string().optional(),
  })
  .strict();

const CopyStatusOptionSchema = z
  .enum(["ACTIVE", "PAUSED", "INHERITED_FROM_SOURCE"])
  .default("PAUSED")
  .describe("Status for the copied object. INHERITED_FROM_SOURCE keeps the source status");

function formatCopyResult(kind: string, sourceId: string, data: CopyResponse): string {
  const newId = data.copied_campaign_id ?? data.copied_adset_id ?? data.copied_ad_id ?? data.id;
  const lines = [
    `${kind} copied successfully.`,
    "",
    `- **New ${kind} ID**: \`${newId ?? "unknown"}\``,
    `- **Source ${kind} ID**: \`${sourceId}\``,
  ];
  if (data.ad_object_ids !== undefined) {
    lines.push(`- **Copied child objects**: \`${JSON.stringify(data.ad_object_ids)}\``);
  }
  return lines.join("\n");
}

// Meta rejects synchronous deep copies once the total number of child ad
// objects (ads + ad sets + campaigns) exceeds 3.
function isDeepCopyLimitError(error: unknown): boolean {
  const metaError = (error as { response?: { data?: { error?: { message?: string } } } })
    ?.response?.data?.error;
  const message = metaError?.message ?? (error instanceof Error ? error.message : "");
  return /ad objects.*too large|too many.*to copy/i.test(message);
}

function copyErrorResult(error: unknown, deepCopy: boolean) {
  const result = errorResult(error);
  if (deepCopy && isDeepCopyLimitError(error)) {
    result.content[0].text +=
      "\n\nDeep copy rejected: Meta only copies up to 3 child ad objects (ads, ad sets and campaigns combined) per synchronous call. " +
      "Retry with deep_copy=false to copy just the top-level object, then copy ad sets and ads individually — or use Meta's async batch API for larger copies.";
  }
  return result;
}

export function registerAdsTools(server: McpServer, client: MetaApiClient): void {
  // ─── List Ad Accounts ─────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_ad_accounts",
    {
      title: "List Meta Ad Accounts",
      description: `Lists all Meta ad accounts accessible to the authenticated user.

Returns ad account IDs (prefixed with act_), names, currency, status, and spend info.

Call this first to get ad account IDs needed for campaign and insights tools.`,
      inputSchema: z
        .object({ response_format: ResponseFormatSchema })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<AdAccount>>("/me/adaccounts", {
          fields: AD_ACCOUNT_FIELDS,
        });

        if (!data.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(data);
          }
          return { content: [{ type: "text", text: "No ad accounts found." }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data);
        }

        const lines = [`# Meta Ad Accounts (${data.data.length})`, ""];
        for (const acct of data.data) {
          lines.push(`## ${acct.name ?? "Unnamed"} (\`${acct.id}\`)`);
          lines.push(`- **Account ID**: \`${acct.account_id ?? acct.id}\``);
          lines.push(`- **Status**: ${acct.account_status}`);
          lines.push(`- **Currency**: ${acct.currency ?? "N/A"}`);
          lines.push(`- **Timezone**: ${acct.timezone_name ?? "N/A"}`);
          if (acct.amount_spent) lines.push(`- **Total Spent**: ${formatNumber(acct.amount_spent)} ${acct.currency ?? ""} (in cents)`);
          if (acct.balance) lines.push(`- **Balance**: ${formatNumber(acct.balance)} ${acct.currency ?? ""} (in cents)`);
          if (acct.business) lines.push(`- **Business**: ${acct.business.name} (\`${acct.business.id}\`)`);
          lines.push("");
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "ad accounts") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Campaigns ───────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_campaigns",
    {
      title: "List Campaigns",
      description: `Lists campaigns for a Meta ad account.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - status_filter (string[], optional): Filter by status: ACTIVE, PAUSED, ARCHIVED, DELETED
  - limit (number): Max results (1–100, default 20)
  - after (string, optional): Pagination cursor

Returns campaign names, objectives, status, and budget info.`,
      inputSchema: z
        .object({
          ad_account_id: z.string().describe("Ad account ID (e.g., act_123456789)"),
          status_filter: z
            .array(z.enum(["ACTIVE", "PAUSED", "ARCHIVED", "DELETED"]))
            .optional()
            .describe("Filter by effective status"),
          limit: z.number().int().min(1).max(100).default(20),
          after: z.string().optional().describe("Pagination cursor"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ ad_account_id, status_filter, limit, after, response_format }) => {
      try {
        const params: Record<string, unknown> = { fields: CAMPAIGN_FIELDS, limit };
        if (status_filter?.length) params.effective_status = JSON.stringify(status_filter);
        if (after) params.after = after;

        const data = await client.get<MetaPaginatedResponse<Campaign>>(
          `/${ad_account_id}/campaigns`,
          params
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No campaigns found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const nextCursor = data.paging?.cursors?.after;
        const lines = [`# Campaigns for \`${ad_account_id}\` (${data.data.length} shown)`, ""];
        for (const c of data.data) {
          lines.push(`## ${c.name} (\`${c.id}\`)`);
          lines.push(`- **Objective**: ${c.objective ?? "N/A"}`);
          lines.push(`- **Status**: ${c.effective_status ?? c.status}`);
          if (c.daily_budget || c.lifetime_budget) {
            lines.push(`- **Budget**: ${formatBudget(c.daily_budget, c.lifetime_budget)}`);
          }
          if (c.budget_remaining) lines.push(`- **Remaining**: ${formatNumber(c.budget_remaining)} cents`);
          if (c.start_time) lines.push(`- **Start**: ${formatDate(c.start_time)}`);
          if (c.stop_time) lines.push(`- **End**: ${formatDate(c.stop_time)}`);
          lines.push(`- **Created**: ${formatDate(c.created_time)}`);
          lines.push("");
        }
        if (nextCursor) lines.push(buildPaginationNote(data.data.length, nextCursor));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "campaigns") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Campaign ─────────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_campaign",
    {
      title: "Get Campaign Details",
      description: `Gets detailed information about a specific campaign.

Args:
  - campaign_id (string): Campaign ID`,
      inputSchema: z
        .object({
          campaign_id: z.string().describe("Campaign ID"),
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
    async ({ campaign_id, response_format }) => {
      try {
        const c = await client.get<Campaign>(`/${campaign_id}`, { fields: CAMPAIGN_FIELDS });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(c, null, 2) }] };
        }

        const lines = [
          `# Campaign: ${c.name}`,
          "",
          `- **ID**: \`${c.id}\``,
          `- **Objective**: ${c.objective ?? "N/A"}`,
          `- **Status**: ${c.effective_status ?? c.status}`,
          c.daily_budget || c.lifetime_budget
            ? `- **Budget**: ${formatBudget(c.daily_budget, c.lifetime_budget)}`
            : "",
          c.budget_remaining ? `- **Remaining**: ${formatNumber(c.budget_remaining)} cents` : "",
          c.start_time ? `- **Start**: ${formatDate(c.start_time)}` : "",
          c.stop_time ? `- **End**: ${formatDate(c.stop_time)}` : "",
          `- **Created**: ${formatDate(c.created_time)}`,
          `- **Updated**: ${formatDate(c.updated_time)}`,
        ]
          .filter(Boolean)
          .join("\n");
        return { content: [{ type: "text", text: lines }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Campaign ──────────────────────────────────────────────────────
  server.registerTool(
    "meta_create_campaign",
    {
      title: "Create Campaign",
      description: `Creates a new campaign in a Meta ad account.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - name (string): Campaign name
  - objective (string): Campaign objective. Common values:
      OUTCOME_AWARENESS, OUTCOME_TRAFFIC, OUTCOME_ENGAGEMENT,
      OUTCOME_LEADS, OUTCOME_APP_PROMOTION, OUTCOME_SALES
  - status (string): ACTIVE or PAUSED (default PAUSED)
  - daily_budget (number, optional): Daily budget in account currency cents
  - lifetime_budget (number, optional): Lifetime budget in cents (requires stop_time)
  - stop_time (string, optional): ISO 8601 end date (required for lifetime budget)
  - bid_strategy (string, optional): Bid strategy. Use LOWEST_COST_WITHOUT_CAP unless a cap is required.
  - special_ad_categories (string[], optional): Required for housing, employment, credit ads
  - is_adset_budget_sharing_enabled (boolean, optional): Allow ad sets to share budget; only applies when no campaign-level budget is set (defaults to false there)
  - validate_only (boolean, optional): Validate the request with Meta without creating the campaign

Note: For OUTCOME_SALES objective, Advantage+ Shopping campaigns are available. These use Meta's AI to optimize targeting and placements automatically. Create a standard campaign first, then use meta_migrate_campaign_to_advantage_plus to convert it.

Returns the new campaign ID.`,
      inputSchema: z
        .object({
          ad_account_id: z.string().describe("Ad account ID (e.g., act_123456789)"),
          name: z.string().min(1).describe("Campaign name"),
          objective: z
            .enum([
              "OUTCOME_AWARENESS",
              "OUTCOME_TRAFFIC",
              "OUTCOME_ENGAGEMENT",
              "OUTCOME_LEADS",
              "OUTCOME_APP_PROMOTION",
              "OUTCOME_SALES",
            ])
            .describe("Campaign objective"),
          status: z.enum(["ACTIVE", "PAUSED"]).default("PAUSED"),
          daily_budget: z.number().int().positive().optional().describe("Daily budget in cents"),
          lifetime_budget: z.number().int().positive().optional().describe("Lifetime budget in cents"),
          stop_time: z.string().optional().describe("End datetime ISO 8601 (required with lifetime_budget)"),
          bid_strategy: z
            .enum(["LOWEST_COST_WITHOUT_CAP", "LOWEST_COST_WITH_BID_CAP", "COST_CAP", "LOWEST_COST_WITH_MIN_ROAS"])
            .optional()
            .describe("Bid strategy. LOWEST_COST_WITHOUT_CAP does not require bid_amount."),
          special_ad_categories: z
            .array(z.enum(["HOUSING", "EMPLOYMENT", "CREDIT", "ISSUES_ELECTIONS_POLITICS", "NONE"]))
            .default(["NONE"])
            .describe("Special ad category compliance"),
          is_adset_budget_sharing_enabled: z
            .boolean()
            .optional()
            .describe("Allow ad sets to share part of their budgets. Only applies when the campaign has no campaign-level budget (neither daily_budget nor lifetime_budget); defaults to false in that case"),
          validate_only: z
            .boolean()
            .optional()
            .describe("Validate the request with Meta without creating the campaign"),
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
    async ({ ad_account_id, name, objective, status, daily_budget, lifetime_budget, stop_time, bid_strategy, special_ad_categories, is_adset_budget_sharing_enabled, validate_only, response_format }) => {
      try {
        const fields: Record<string, unknown> = {
          name,
          objective,
          status,
          special_ad_categories,
        };
        if (daily_budget) fields.daily_budget = daily_budget;
        if (bid_strategy) fields.bid_strategy = bid_strategy;
        if (lifetime_budget) fields.lifetime_budget = lifetime_budget;
        if (stop_time) fields.stop_time = stop_time;
        if (validate_only) fields.execution_options = ["validate_only"];
        // Graph API requires is_adset_budget_sharing_enabled when the campaign
        // has no campaign-level budget (error 4834004); it is ignored for
        // campaigns that do have one, so only send it in that case.
        if (!daily_budget && !lifetime_budget) {
          fields.is_adset_budget_sharing_enabled = is_adset_budget_sharing_enabled ?? false;
        }

        const result = await client.post<{ id: string }>(
          `/${ad_account_id}/campaigns`,
          fields
        );

        if (response_format === "json") {
          return {
            content: [{
              type: "text",
              text: JSON.stringify(validate_only ? { ...result, validated_only: true, created: false } : result, null, 2),
            }],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: validate_only
                ? `Campaign validated successfully — nothing was created.\n\n- **Name**: ${name}\n- **Objective**: ${objective}`
                : `Campaign created successfully.\n\n- **Campaign ID**: \`${result.id}\`\n- **Name**: ${name}\n- **Objective**: ${objective}\n- **Status**: ${status}`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Campaign ──────────────────────────────────────────────────────
  server.registerTool(
    "meta_update_campaign",
    {
      title: "Update Campaign",
      description: `Updates an existing campaign. Only provided fields are changed.

Can also migrate a campaign to Advantage+ Shopping by setting migrate_to_advantage_plus to true.

Args:
  - campaign_id (string): Campaign ID to update
  - name (string, optional): New campaign name
  - status (string, optional): ACTIVE, PAUSED, or ARCHIVED
  - daily_budget (number, optional): New daily budget in cents
  - lifetime_budget (number, optional): New lifetime budget in cents
  - bid_strategy (string, optional): New bid strategy
  - is_adset_budget_sharing_enabled (boolean, optional): Allow ad sets to share part of their budgets
  - migrate_to_advantage_plus (boolean, optional): Migrate this campaign to Advantage+ Shopping (keeps original campaign ID)`,
      inputSchema: z
        .object({
          campaign_id: z.string().describe("Campaign ID"),
          name: z.string().optional(),
          status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
          daily_budget: z.number().int().positive().optional(),
          lifetime_budget: z.number().int().positive().optional(),
          bid_strategy: z
            .enum(["LOWEST_COST_WITHOUT_CAP", "LOWEST_COST_WITH_BID_CAP", "COST_CAP", "LOWEST_COST_WITH_MIN_ROAS"])
            .optional(),
          migrate_to_advantage_plus: z.boolean().optional().describe("Migrate this campaign to Advantage+ Shopping (keeps original campaign ID)"),
          is_adset_budget_sharing_enabled: z.boolean().optional().describe("Allow ad sets to share part of their budgets"),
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
    async ({ campaign_id, name, status, daily_budget, lifetime_budget, bid_strategy, migrate_to_advantage_plus, is_adset_budget_sharing_enabled, response_format }) => {
      try {
        const fields: Record<string, unknown> = {};
        if (name) fields.name = name;
        if (status) fields.status = status;
        if (daily_budget) fields.daily_budget = daily_budget;
        if (lifetime_budget) fields.lifetime_budget = lifetime_budget;
        if (bid_strategy) fields.bid_strategy = bid_strategy;
        if (migrate_to_advantage_plus !== undefined) fields.migrate_to_advantage_plus = migrate_to_advantage_plus;
        if (is_adset_budget_sharing_enabled !== undefined) fields.is_adset_budget_sharing_enabled = is_adset_budget_sharing_enabled;

        const result = await client.post<{ success: boolean }>(`/${campaign_id}`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: `Campaign \`${campaign_id}\` updated successfully.`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Campaign ──────────────────────────────────────────────────────
  server.registerTool(
    "meta_delete_campaign",
    {
      title: "Delete Campaign",
      description: `Deletes (archives) a campaign. This cannot be undone.

Args:
  - campaign_id (string): Campaign ID to delete`,
      inputSchema: z
        .object({
          campaign_id: z.string().describe("Campaign ID"),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ campaign_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${campaign_id}`);
        return {
          content: [
            {
              type: "text",
              text: result.success
                ? `Campaign \`${campaign_id}\` deleted successfully.`
                : `Failed to delete campaign \`${campaign_id}\`.`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Migrate Campaign to Advantage+ ──────────────────────────────────────
  server.registerTool(
    "meta_migrate_campaign_to_advantage_plus",
    {
      title: "Migrate Campaign to Advantage+",
      description: `Migrates an existing campaign to Advantage+ Shopping (formerly ASC).

Advantage+ Shopping campaigns use Meta's AI to automatically optimize targeting, placements, and creative delivery for online sales. After migration, Meta handles audience selection and budget allocation across placements for better ROAS.

The campaign keeps its original ID — this is an in-place conversion, not a new campaign.

Args:
  - campaign_id (string): Campaign ID to migrate
  - ad_account_id (string): Ad account ID (e.g., act_123456789)`,
      inputSchema: z
        .object({
          campaign_id: z.string().describe("Campaign ID to migrate"),
          ad_account_id: z.string().describe("Ad account ID (e.g., act_123456789)"),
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
    async ({ campaign_id, ad_account_id, response_format }) => {
      try {
        const result = await client.post<{ success: boolean }>(`/${campaign_id}`, {
          migrate_to_advantage_plus: true,
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify({ success: true, campaign_id, ad_account_id }, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: `Campaign \`${campaign_id}\` migrated to Advantage+ Shopping successfully.\n\n- **Campaign ID**: \`${campaign_id}\` (unchanged)\n- **Ad Account**: \`${ad_account_id}\`\n\nThe campaign now uses Meta's AI for automated targeting, placements, and creative optimization.`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Ad Sets ─────────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_adsets",
    {
      title: "List Ad Sets",
      description: `Lists ad sets for a campaign or ad account.

Args:
  - campaign_id (string, optional): Filter by campaign ID
  - ad_account_id (string, optional): Ad account ID (use if not filtering by campaign)
  - status_filter (string[], optional): ACTIVE, PAUSED, ARCHIVED, DELETED
  - limit (number): Max results (default 20)
  - after (string, optional): Pagination cursor

Provide either campaign_id or ad_account_id.`,
      inputSchema: z
        .object({
          campaign_id: z.string().optional().describe("Filter by campaign ID"),
          ad_account_id: z.string().optional().describe("Ad account ID (if no campaign filter)"),
          status_filter: z
            .array(z.enum(["ACTIVE", "PAUSED", "ARCHIVED", "DELETED"]))
            .optional(),
          limit: z.number().int().min(1).max(100).default(20),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ campaign_id, ad_account_id, status_filter, limit, after, response_format }) => {
      try {
        const parentId = campaign_id ?? ad_account_id;
        if (!parentId) {
          return {
            content: [{ type: "text", text: "Error: Provide either campaign_id or ad_account_id." }], isError: true,
          };
        }

        const params: Record<string, unknown> = { fields: ADSET_FIELDS, limit };
        if (status_filter?.length) params.effective_status = JSON.stringify(status_filter);
        if (after) params.after = after;

        const data = await client.get<MetaPaginatedResponse<AdSet>>(
          `/${parentId}/adsets`,
          params
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No ad sets found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const nextCursor = data.paging?.cursors?.after;
        const lines = [`# Ad Sets (${data.data.length} shown)`, ""];
        for (const s of data.data) {
          lines.push(`## ${s.name} (\`${s.id}\`)`);
          lines.push(`- **Campaign**: \`${s.campaign_id}\``);
          lines.push(`- **Status**: ${s.effective_status ?? s.status}`);
          lines.push(`- **Budget**: ${formatBudget(s.daily_budget, s.lifetime_budget)}`);
          lines.push(`- **Optimization Goal**: ${s.optimization_goal ?? "N/A"}`);
          lines.push(`- **Billing Event**: ${s.billing_event ?? "N/A"}`);
          if (s.start_time) lines.push(`- **Start**: ${formatDate(s.start_time)}`);
          if (s.end_time) lines.push(`- **End**: ${formatDate(s.end_time)}`);
          lines.push("");
        }
        if (nextCursor) lines.push(buildPaginationNote(data.data.length, nextCursor));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "ad sets") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Ad Set ─────────────────────────────────────────────────────────
  server.registerTool(
    "meta_create_adset",
    {
      title: "Create Ad Set",
      description: `Creates a new ad set within a campaign.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - campaign_id (string): Parent campaign ID
  - name (string): Ad set name
  - daily_budget (number, optional): Daily budget in cents
  - lifetime_budget (number, optional): Lifetime budget in cents (requires end_time)
  - billing_event (string): How you're charged: IMPRESSIONS, LINK_CLICKS, etc.
  - optimization_goal (string): What to optimize for: REACH, LINK_CLICKS, CONVERSIONS, etc.
  - bid_strategy (string, optional): Bid strategy. Use LOWEST_COST_WITHOUT_CAP unless a cap is required.
  - bid_amount (number, optional): Bid amount in cents (required for bid-cap strategies).
  - promoted_object (object, optional): Promoted object, for example {"page_id": "123456789"}.
  - dsa_beneficiary (string, optional): EU DSA beneficiary name (who is promoted).
  - dsa_payor (string, optional): EU DSA payor name (who pays).
  - targeting (object): Targeting spec JSON. Example: {"geo_locations": {"countries": ["US"]}, "age_min": 18, "age_max": 65}
  - start_time (string, optional): ISO 8601 start time
  - end_time (string, optional): ISO 8601 end time (required with lifetime_budget)
  - status (string): ACTIVE or PAUSED (default PAUSED)
  - placement_soft_opt_out (string[], optional): Placements to soft opt-out (up to 5% spend may still go to these). Only for Sales/Leads objectives.
  - validate_only (boolean, optional): Validate the request with Meta without creating the ad set

Returns the new ad set ID.`,
      inputSchema: z
        .object({
          ad_account_id: z.string().describe("Ad account ID"),
          campaign_id: z.string().describe("Parent campaign ID"),
          name: z.string().min(1),
          daily_budget: z.number().int().positive().optional(),
          lifetime_budget: z.number().int().positive().optional(),
          billing_event: z
            .enum(["IMPRESSIONS", "LINK_CLICKS", "POST_ENGAGEMENT", "PAGE_LIKES", "APP_INSTALLS", "VIDEO_VIEWS"])
            .describe("Billing event type"),
          optimization_goal: z
            .enum([
              "REACH",
              "LINK_CLICKS",
              "CONVERSIONS",
              "LANDING_PAGE_VIEWS",
              "APP_INSTALLS",
              "VIDEO_VIEWS",
              "LEAD_GENERATION",
              "ENGAGED_USERS",
              "PAGE_LIKES",
            ])
            .describe("Optimization goal"),
          bid_strategy: z
            .enum(["LOWEST_COST_WITHOUT_CAP", "LOWEST_COST_WITH_BID_CAP", "COST_CAP", "LOWEST_COST_WITH_MIN_ROAS"])
            .optional()
            .describe("Bid strategy. LOWEST_COST_WITHOUT_CAP does not require bid_amount."),
          bid_amount: z.number().int().positive().optional().describe("Bid amount in cents for bid-cap strategies"),
          promoted_object: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("Promoted object, for example {page_id: '123456789'}"),
          dsa_beneficiary: z.string().optional(),
          dsa_payor: z.string().optional(),
          targeting: z
            .record(z.string(), z.unknown())
            .describe("Targeting spec object (geo_locations, age, interests, etc.)"),
          start_time: z.string().optional(),
          end_time: z.string().optional(),
          status: z.enum(["ACTIVE", "PAUSED"]).default("PAUSED"),
          placement_soft_opt_out: z.array(z.string()).optional().describe("Placements to soft opt-out (up to 5% spend may still go to these for better performance). Only for Sales/Leads objectives."),
          validate_only: z.boolean().optional().describe("Validate the request with Meta without creating the ad set"),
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
    async ({ ad_account_id, campaign_id, name, daily_budget, lifetime_budget, billing_event, optimization_goal, bid_strategy, bid_amount, promoted_object, dsa_beneficiary, dsa_payor, targeting, start_time, end_time, status, placement_soft_opt_out, validate_only, response_format }) => {
      try {
        const fields: Record<string, unknown> = {
          campaign_id,
          name,
          billing_event,
          optimization_goal,
          targeting,
          status,
        };
        if (bid_strategy) fields.bid_strategy = bid_strategy;
        if (bid_amount) fields.bid_amount = bid_amount;
        if (promoted_object) fields.promoted_object = promoted_object;
        if (dsa_beneficiary) fields.dsa_beneficiary = dsa_beneficiary;
        if (dsa_payor) fields.dsa_payor = dsa_payor;
        if (daily_budget) fields.daily_budget = daily_budget;
        if (lifetime_budget) fields.lifetime_budget = lifetime_budget;
        if (start_time) fields.start_time = start_time;
        if (end_time) fields.end_time = end_time;
        if (placement_soft_opt_out) fields.placement_soft_opt_out = placement_soft_opt_out;
        if (validate_only) fields.execution_options = ["validate_only"];

        const result = await client.post<{ id: string }>(
          `/${ad_account_id}/adsets`,
          fields
        );

        if (response_format === "json") {
          return {
            content: [{
              type: "text",
              text: JSON.stringify(validate_only ? { ...result, validated_only: true, created: false } : result, null, 2),
            }],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: validate_only
                ? `Ad set validated successfully — nothing was created.\n\n- **Name**: ${name}\n- **Status**: ${status}`
                : `Ad set created successfully.\n\n- **Ad Set ID**: \`${result.id}\`\n- **Name**: ${name}\n- **Status**: ${status}`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Ad Set ────────────────────────────────────────────────────────
  server.registerTool(
    "meta_update_adset",
    {
      title: "Update Ad Set",
      description: `Updates an existing ad set. Only provided fields are changed.

Args:
  - adset_id (string): Ad set ID to update
  - name (string, optional): New name
  - status (string, optional): ACTIVE, PAUSED, or ARCHIVED
  - daily_budget (number, optional): New daily budget in cents
  - bid_strategy (string, optional): New bid strategy
  - bid_amount (number, optional): New bid amount in cents (required for bid-cap strategies)
  - dsa_beneficiary (string, optional): EU DSA beneficiary name (who is promoted)
  - dsa_payor (string, optional): EU DSA payor name (who pays)
  - end_time (string, optional): New end time ISO 8601
  - placement_soft_opt_out (string[], optional): Placements to soft opt-out (up to 5% spend may still go to these). Only for Sales/Leads objectives.`,
      inputSchema: z
        .object({
          adset_id: z.string(),
          name: z.string().optional(),
          status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
          daily_budget: z.number().int().positive().optional(),
          bid_strategy: z
            .enum(["LOWEST_COST_WITHOUT_CAP", "LOWEST_COST_WITH_BID_CAP", "COST_CAP", "LOWEST_COST_WITH_MIN_ROAS"])
            .optional(),
          bid_amount: z.number().int().positive().optional(),
          dsa_beneficiary: z.string().optional(),
          dsa_payor: z.string().optional(),
          end_time: z.string().optional(),
          placement_soft_opt_out: z.array(z.string()).optional().describe("Placements to soft opt-out (up to 5% spend may still go to these for better performance). Only for Sales/Leads objectives."),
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
    async ({ adset_id, name, status, daily_budget, bid_strategy, bid_amount, dsa_beneficiary, dsa_payor, end_time, placement_soft_opt_out, response_format }) => {
      try {
        const fields: Record<string, unknown> = {};
        if (name) fields.name = name;
        if (status) fields.status = status;
        if (daily_budget) fields.daily_budget = daily_budget;
        if (bid_strategy) fields.bid_strategy = bid_strategy;
        if (bid_amount) fields.bid_amount = bid_amount;
        if (dsa_beneficiary) fields.dsa_beneficiary = dsa_beneficiary;
        if (dsa_payor) fields.dsa_payor = dsa_payor;
        if (end_time) fields.end_time = end_time;
        if (placement_soft_opt_out) fields.placement_soft_opt_out = placement_soft_opt_out;

        await client.post(`/${adset_id}`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify({ success: true, id: adset_id }, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Ad set \`${adset_id}\` updated successfully.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Ads ─────────────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_ads",
    {
      title: "List Ads",
      description: `Lists ads for an ad set, campaign, or ad account.

Args:
  - adset_id (string, optional): Filter by ad set
  - campaign_id (string, optional): Filter by campaign
  - ad_account_id (string, optional): List all ads in account
  - status_filter (string[], optional): ACTIVE, PAUSED, ARCHIVED, DELETED
  - limit (number): Max results (default 20)
  - after (string, optional): Pagination cursor

Provide one of adset_id, campaign_id, or ad_account_id.`,
      inputSchema: z
        .object({
          adset_id: z.string().optional(),
          campaign_id: z.string().optional(),
          ad_account_id: z.string().optional(),
          status_filter: z
            .array(z.enum(["ACTIVE", "PAUSED", "ARCHIVED", "DELETED"]))
            .optional(),
          limit: z.number().int().min(1).max(100).default(20),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ adset_id, campaign_id, ad_account_id, status_filter, limit, after, response_format }) => {
      try {
        const parentId = adset_id ?? campaign_id ?? ad_account_id;
        if (!parentId) {
          return {
            content: [{ type: "text", text: "Error: Provide adset_id, campaign_id, or ad_account_id." }], isError: true,
          };
        }

        const params: Record<string, unknown> = { fields: AD_FIELDS, limit };
        if (status_filter?.length) params.effective_status = JSON.stringify(status_filter);
        if (after) params.after = after;

        const data = await client.get<MetaPaginatedResponse<Ad>>(`/${parentId}/ads`, params);

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No ads found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const nextCursor = data.paging?.cursors?.after;
        const lines = [`# Ads (${data.data.length} shown)`, ""];
        for (const ad of data.data) {
          lines.push(`## ${ad.name} (\`${ad.id}\`)`);
          lines.push(`- **Ad Set**: \`${ad.adset_id}\``);
          lines.push(`- **Campaign**: \`${ad.campaign_id}\``);
          lines.push(`- **Status**: ${ad.effective_status ?? ad.status}`);
          if (ad.creative) lines.push(`- **Creative ID**: \`${ad.creative.id}\``);
          if (ad.preview_shareable_link) lines.push(`- **Preview**: ${ad.preview_shareable_link}`);
          lines.push(`- **Created**: ${formatDate(ad.created_time)}`);
          lines.push("");
        }
        if (nextCursor) lines.push(buildPaginationNote(data.data.length, nextCursor));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "ads") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Ad ─────────────────────────────────────────────────────────────
  server.registerTool(
    "meta_create_ad",
    {
      title: "Create Ad",
      description: `Creates a new ad within an ad set.

Args:
  - ad_account_id (string): Ad account ID
  - adset_id (string): Parent ad set ID
  - name (string): Ad name
  - creative_id (string): Ad creative ID (from meta_list_ad_creatives or meta_create_ad_creative)
  - status (string): ACTIVE or PAUSED (default PAUSED)
  - validate_only (boolean, optional): Validate the request with Meta without creating the ad

Returns the new ad ID.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          adset_id: z.string(),
          name: z.string().min(1),
          creative_id: z.string().describe("Ad creative ID"),
          status: z.enum(["ACTIVE", "PAUSED"]).default("PAUSED"),
          validate_only: z.boolean().optional().describe("Validate the request with Meta without creating the ad"),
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
    async ({ ad_account_id, adset_id, name, creative_id, status, validate_only, response_format }) => {
      try {
        const fields: Record<string, unknown> = {
          adset_id,
          name,
          creative: { creative_id },
          status,
        };
        if (validate_only) fields.execution_options = ["validate_only"];

        const result = await client.post<{ id: string }>(`/${ad_account_id}/ads`, fields);

        if (response_format === "json") {
          return {
            content: [{
              type: "text",
              text: JSON.stringify(validate_only ? { ...result, validated_only: true, created: false } : result, null, 2),
            }],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: validate_only
                ? `Ad validated successfully — nothing was created.\n\n- **Name**: ${name}\n- **Status**: ${status}`
                : `Ad created successfully.\n\n- **Ad ID**: \`${result.id}\`\n- **Name**: ${name}\n- **Status**: ${status}`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Copy Campaign ────────────────────────────────────────────────────────
  server.registerTool(
    "meta_copy_campaign",
    {
      title: "Copy Campaign",
      description: `Copies an existing campaign via POST /{campaign_id}/copies.

Args:
  - campaign_id (string): Source campaign ID to copy
  - deep_copy (boolean): Copy all child ad sets and ads (default false). Synchronous deep copies are limited to 3 child ad objects total — larger copies are rejected.
  - status_option (string): ACTIVE, PAUSED, or INHERITED_FROM_SOURCE (default PAUSED)
  - rename_options (object, optional): { rename_strategy: DEEP_RENAME|ONLY_TOP_LEVEL_RENAME|NO_RENAME, rename_prefix?, rename_suffix? }
  - start_time (string, optional): ISO 8601 start time for the copied campaign
  - end_time (string, optional): ISO 8601 end time for copied ad sets under the campaign

Returns the new campaign ID plus any copied child object IDs.`,
      inputSchema: z
        .object({
          campaign_id: z.string().describe("Source campaign ID"),
          deep_copy: z.boolean().default(false).describe("Copy child ad sets and ads"),
          status_option: CopyStatusOptionSchema,
          rename_options: CopyRenameOptionsSchema.optional(),
          start_time: z.string().optional().describe("ISO 8601 start time"),
          end_time: z.string().optional().describe("ISO 8601 end time for copied ad sets"),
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
    async ({ campaign_id, deep_copy, status_option, rename_options, start_time, end_time, response_format }) => {
      try {
        const fields: Record<string, unknown> = {
          deep_copy,
          status_option,
        };
        if (rename_options) fields.rename_options = rename_options;
        if (start_time) fields.start_time = start_time;
        if (end_time) fields.end_time = end_time;

        const result = await client.post<CopyResponse>(`/${campaign_id}/copies`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: formatCopyResult("Campaign", campaign_id, result) }] };
      } catch (error) {
        return copyErrorResult(error, deep_copy);
      }
    }
  );

  // ─── Copy Ad Set ──────────────────────────────────────────────────────────
  server.registerTool(
    "meta_copy_adset",
    {
      title: "Copy Ad Set",
      description: `Copies an existing ad set via POST /{adset_id}/copies.

Args:
  - adset_id (string): Source ad set ID to copy
  - campaign_id (string, optional): Target campaign ID. If omitted, copies under the original campaign.
  - deep_copy (boolean): Copy all child ads (default false). Synchronous deep copies are limited to 3 child ad objects total — larger copies are rejected.
  - status_option (string): ACTIVE, PAUSED, or INHERITED_FROM_SOURCE (default PAUSED)
  - rename_options (object, optional): { rename_strategy: DEEP_RENAME|ONLY_TOP_LEVEL_RENAME|NO_RENAME, rename_prefix?, rename_suffix? }
  - start_time (string, optional): ISO 8601 start time
  - end_time (string, optional): ISO 8601 end time

Returns the new ad set ID plus any copied child ad IDs.`,
      inputSchema: z
        .object({
          adset_id: z.string().describe("Source ad set ID"),
          campaign_id: z.string().optional().describe("Target campaign ID (defaults to source campaign)"),
          deep_copy: z.boolean().default(false).describe("Copy child ads"),
          status_option: CopyStatusOptionSchema,
          rename_options: CopyRenameOptionsSchema.optional(),
          start_time: z.string().optional().describe("ISO 8601 start time"),
          end_time: z.string().optional().describe("ISO 8601 end time"),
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
    async ({ adset_id, campaign_id, deep_copy, status_option, rename_options, start_time, end_time, response_format }) => {
      try {
        const fields: Record<string, unknown> = {
          deep_copy,
          status_option,
        };
        if (campaign_id) fields.campaign_id = campaign_id;
        if (rename_options) fields.rename_options = rename_options;
        if (start_time) fields.start_time = start_time;
        if (end_time) fields.end_time = end_time;

        const result = await client.post<CopyResponse>(`/${adset_id}/copies`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: formatCopyResult("Ad Set", adset_id, result) }] };
      } catch (error) {
        return copyErrorResult(error, deep_copy);
      }
    }
  );

  // ─── Copy Ad ──────────────────────────────────────────────────────────────
  server.registerTool(
    "meta_copy_ad",
    {
      title: "Copy Ad",
      description: `Copies an existing ad via POST /{ad_id}/copies.

Args:
  - ad_id (string): Source ad ID to copy
  - adset_id (string, optional): Target ad set ID. If omitted, copies under the original ad set.
  - status_option (string): ACTIVE, PAUSED, or INHERITED_FROM_SOURCE (default PAUSED)
  - rename_options (object, optional): { rename_strategy: DEEP_RENAME|ONLY_TOP_LEVEL_RENAME|NO_RENAME, rename_prefix?, rename_suffix? }

Returns the new ad ID.`,
      inputSchema: z
        .object({
          ad_id: z.string().describe("Source ad ID"),
          adset_id: z.string().optional().describe("Target ad set ID (defaults to source ad set)"),
          status_option: CopyStatusOptionSchema,
          rename_options: CopyRenameOptionsSchema.optional(),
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
    async ({ ad_id, adset_id, status_option, rename_options, response_format }) => {
      try {
        const fields: Record<string, unknown> = { status_option };
        if (adset_id) fields.adset_id = adset_id;
        if (rename_options) fields.rename_options = rename_options;

        const result = await client.post<CopyResponse>(`/${ad_id}/copies`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: formatCopyResult("Ad", ad_id, result) }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Ad ────────────────────────────────────────────────────────────
  server.registerTool(
    "meta_update_ad",
    {
      title: "Update Ad",
      description: `Updates an existing ad's status or name.

Args:
  - ad_id (string): Ad ID
  - name (string, optional): New name
  - status (string, optional): ACTIVE, PAUSED, or ARCHIVED`,
      inputSchema: z
        .object({
          ad_id: z.string(),
          name: z.string().optional(),
          status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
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
    async ({ ad_id, name, status, response_format }) => {
      try {
        const fields: Record<string, unknown> = {};
        if (name) fields.name = name;
        if (status) fields.status = status;

        await client.post(`/${ad_id}`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify({ success: true, id: ad_id }, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Ad \`${ad_id}\` updated successfully.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Ad Creatives ────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_ad_creatives",
    {
      title: "List Ad Creatives",
      description: `Lists ad creatives for an ad account.

Args:
  - ad_account_id (string): Ad account ID
  - limit (number): Max results (default 20)
  - after (string, optional): Pagination cursor

Returns creative IDs, names, and associated page post IDs.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          limit: z.number().int().min(1).max(100).default(20),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ ad_account_id, limit, after, response_format }) => {
      try {
        const params: Record<string, unknown> = { fields: CREATIVE_FIELDS, limit };
        if (after) params.after = after;

        const data = await client.get<MetaPaginatedResponse<AdCreative>>(
          `/${ad_account_id}/adcreatives`,
          params
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No creatives found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const nextCursor = data.paging?.cursors?.after;
        const lines = [`# Ad Creatives (${data.data.length} shown)`, ""];
        for (const cr of data.data) {
          lines.push(`## ${cr.name ?? "Unnamed"} (\`${cr.id}\`)`);
          if (cr.title) lines.push(`- **Title**: ${cr.title}`);
          if (cr.body) lines.push(`- **Body**: ${truncateField(cr.body, 150)}`);
          if (cr.object_type) lines.push(`- **Type**: ${cr.object_type}`);
          if (cr.object_story_id) lines.push(`- **Post ID**: \`${cr.object_story_id}\``);
          if (cr.image_url) lines.push(`- **Image**: ${cr.image_url}`);
          lines.push("");
        }
        if (nextCursor) lines.push(buildPaginationNote(data.data.length, nextCursor));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "creatives") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Ad Creative ───────────────────────────────────────────────────
  server.registerTool(
    "meta_create_ad_creative",
    {
      title: "Create Ad Creative",
      description: `Creates an ad creative from an existing Facebook Page post.

Args:
  - ad_account_id (string): Ad account ID
  - name (string): Creative name
  - page_id (string): Facebook Page ID that owns the post
  - object_story_id (string, optional): Use an existing published post as creative (format: {page_id}_{post_id})
  - title (string, optional): Ad headline
  - body (string, optional): Ad body text
  - image_url (string, optional): Image URL for the creative
  - link_url (string, optional): Destination URL

Returns the new creative ID.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          name: z.string().min(1),
          page_id: z.string().describe("Facebook Page ID"),
          object_story_id: z.string().optional().describe("Existing post ID as {page_id}_{post_id}"),
          title: z.string().optional(),
          body: z.string().optional(),
          image_url: z.string().url().optional(),
          link_url: z.string().url().optional(),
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
    async ({ ad_account_id, name, page_id, object_story_id, title, body, image_url, link_url, response_format }) => {
      try {
        const fields: Record<string, unknown> = { name };

        if (object_story_id) {
          fields.object_story_id = object_story_id;
        } else {
          // Build object_story_spec for new creative
          const linkData: Record<string, unknown> = {};
          if (title) linkData.name = title;
          if (body) linkData.description = body;
          if (image_url) linkData.picture = image_url;
          if (link_url) linkData.link = link_url;

          fields.object_story_spec = {
            page_id,
            link_data: linkData,
          };
        }

        const result = await client.post<{ id: string }>(
          `/${ad_account_id}/adcreatives`,
          fields
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: `Ad creative created successfully.\n\n- **Creative ID**: \`${result.id}\`\n- **Name**: ${name}`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Ad Preview ────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad_preview",
    {
      title: "Get Ad Preview",
      description: `Generates a preview URL for an ad or creative.

Args:
  - ad_id (string, optional): Existing ad ID
  - creative_id (string, optional): Creative ID to preview
  - ad_format (string): Preview format — DESKTOP_FEED_STANDARD, MOBILE_FEED_STANDARD, INSTAGRAM_STANDARD, INSTAGRAM_STORY, RIGHT_COLUMN_STANDARD

Provide either ad_id or creative_id.`,
      inputSchema: z
        .object({
          ad_id: z.string().optional(),
          creative_id: z.string().optional(),
          ad_format: z
            .enum([
              "DESKTOP_FEED_STANDARD",
              "MOBILE_FEED_STANDARD",
              "INSTAGRAM_STANDARD",
              "INSTAGRAM_STORY",
              "RIGHT_COLUMN_STANDARD",
              "MARKETPLACE_MOBILE",
              "AUDIENCE_NETWORK_OUTSTREAM_VIDEO",
            ])
            .default("MOBILE_FEED_STANDARD"),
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
    async ({ ad_id, creative_id, ad_format, response_format }) => {
      try {
        const targetId = ad_id ?? creative_id;
        if (!targetId) {
          return { content: [{ type: "text", text: "Error: Provide ad_id or creative_id." }], isError: true };
        }

        const data = await client.get<{ data: Array<{ body: string }> }>(
          `/${targetId}/previews`,
          { ad_format }
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const preview = data.data?.[0]?.body ?? "No preview available.";
        return { content: [{ type: "text", text: `# Ad Preview (${ad_format})\n\n${preview}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Ad ─────────────────────────────────────────────────────────
  server.registerTool(
    "meta_delete_ad",
    {
      title: "Delete Ad",
      description: `Deletes an ad permanently.

Args:
  - ad_id (string): Ad ID to delete`,
      inputSchema: z
        .object({
          ad_id: z.string(),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ ad_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${ad_id}`);
        return {
          content: [{
            type: "text",
            text: result.success ? `Ad \`${ad_id}\` deleted.` : `Failed to delete ad \`${ad_id}\`.`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Ad Set ─────────────────────────────────────────────────────
  server.registerTool(
    "meta_delete_adset",
    {
      title: "Delete Ad Set",
      description: `Deletes an ad set permanently.

Args:
  - adset_id (string): Ad set ID to delete`,
      inputSchema: z
        .object({
          adset_id: z.string(),
        })
        .strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ adset_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${adset_id}`);
        return {
          content: [{
            type: "text",
            text: result.success ? `Ad set \`${adset_id}\` deleted.` : `Failed to delete ad set \`${adset_id}\`.`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Ad Account Users ──────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad_account_users",
    {
      title: "Get Ad Account Users",
      description: `Lists users who have access to an ad account with their roles.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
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
    async ({ ad_account_id, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<{
          id: string;
          name: string;
          role: number;
          permissions: string[];
        }>>(`/${ad_account_id}/users`, {
          fields: "id,name,role,permissions",
        });

        if (!data.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(data);
          }
          return { content: [{ type: "text", text: "No users found for this ad account." }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data);
        }

        const roleMap: Record<number, string> = { 1001: "Admin", 1002: "Advertiser", 1003: "Analyst" };
        const lines = [`# Ad Account Users (${data.data.length})`, ""];
        for (const user of data.data) {
          lines.push(`- **${user.name}** (\`${user.id}\`) — ${roleMap[user.role] ?? `Role ${user.role}`}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Upload Ad Image ───────────────────────────────────────────────────
  server.registerTool(
    "meta_upload_ad_image",
    {
      title: "Upload Ad Image",
      description: `Uploads an image to an ad account's image library for use in creatives.
The image is downloaded from the URL server-side and uploaded as raw bytes
(the Graph API \'url\' parameter is unavailable for this app's access tier).

Args:
  - ad_account_id (string): Ad account ID
  - url (string): Public URL of the image to upload (max 8MB)
  - name (string, optional): Name for the uploaded image

Returns: Image hash (used when creating ad creatives).`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          url: z.string().url().describe("Public image URL"),
          name: z.string().optional(),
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
    async ({ ad_account_id, url, name, response_format }) => {
      try {
        // Meta only accepts `bytes` uploads for this app tier; the `url`
        // parameter returns error #3 (missing capability). Fetch the image
        // server-side and send it as base64 instead.
        const imageResponse = await fetch(url, {
          signal: AbortSignal.timeout(30000),
          headers: { "User-Agent": "Mozilla/5.0 (compatible; meta-mcp-server/1.0)" },
        });
        if (!imageResponse.ok) {
          return { content: [{ type: "text", text: `Error: failed to download image (${imageResponse.status} ${imageResponse.statusText}).` }], isError: true };
        }
        const contentLength = Number(imageResponse.headers.get("content-length") ?? "0");
        if (contentLength > 8 * 1024 * 1024) {
          return { content: [{ type: "text", text: "Error: image exceeds the 8MB ad image limit." }], isError: true };
        }
        const bytes = Buffer.from(await imageResponse.arrayBuffer());
        if (bytes.length === 0) {
          return { content: [{ type: "text", text: "Error: downloaded image is empty." }], isError: true };
        }
        if (bytes.length > 8 * 1024 * 1024) {
          return { content: [{ type: "text", text: "Error: image exceeds the 8MB ad image limit." }], isError: true };
        }

        const fields: Record<string, unknown> = { bytes: bytes.toString("base64") };
        if (name) fields.name = name;

        const result = await client.post<{ images: Record<string, { hash: string; url: string }> }>(
          `/${ad_account_id}/adimages`,
          fields
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        const images = Object.values(result.images ?? {});
        const img = images[0];
        return {
          content: [{
            type: "text",
            text: img
              ? `Image uploaded.\n\n- **Hash**: \`${img.hash}\`\n- **URL**: ${img.url}`
              : "Image upload response received but no hash returned.",
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Targeting Search: Interests ───────────────────────────────────────
  server.registerTool(
    "meta_search_targeting_interests",
    {
      title: "Search Targeting Interests",
      description: `Searches for interest-based targeting options for ad sets.

Args:
  - q (string): Search query (e.g., "yoga", "cooking")
  - limit (number): Max results (default 50)

Returns: Interest IDs and names to use in ad set targeting.`,
      inputSchema: z
        .object({
          q: z.string().min(1).describe("Interest search query"),
          limit: z.number().int().min(1).max(100).default(50),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ q, limit, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<{ id: string; name: string; audience_size_lower_bound?: number; audience_size_upper_bound?: number; path?: string[]; topic?: string }>>(
          "/search",
          { type: "adinterest", q, limit }
        );

        if (!data.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(data);
          }
          return { content: [{ type: "text", text: `No interests found for "${q}".` }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data);
        }

        const lines = [`# Targeting Interests: "${q}" (${data.data.length})`, ""];
        for (const i of data.data) {
          const size = i.audience_size_lower_bound ? `~${formatNumber(i.audience_size_lower_bound)}–${formatNumber(i.audience_size_upper_bound)}` : "N/A";
          lines.push(`- **${i.name}** (\`${i.id}\`) — Audience: ${size}${i.path?.length ? ` | Path: ${i.path.join(" > ")}` : ""}`);
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "interests") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Targeting Search: Geolocations ────────────────────────────────────
  server.registerTool(
    "meta_search_targeting_geolocations",
    {
      title: "Search Targeting Geolocations",
      description: `Searches for geographic targeting options (countries, regions, cities, zip codes).

Args:
  - q (string): Location search query (e.g., "New York", "United Kingdom")
  - type (string): Location type — country, region, city, zip, geo_market, electoral_district
  - limit (number): Max results (default 25)

Returns: Location keys to use in ad set targeting.`,
      inputSchema: z
        .object({
          q: z.string().min(1),
          type: z.enum(["country", "region", "city", "zip", "geo_market", "electoral_district"]).default("city"),
          limit: z.number().int().min(1).max(100).default(25),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ q, type, limit, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<{ key: string; name: string; type: string; country_code?: string; region?: string; supports_city?: boolean; supports_region?: boolean }>>(
          "/search",
          { type: "adgeolocation", q, location_types: `["${type}"]`, limit }
        );

        if (!data.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(data);
          }
          return { content: [{ type: "text", text: `No geolocations found for "${q}".` }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data);
        }

        const lines = [`# Geolocations: "${q}" (${data.data.length})`, ""];
        for (const loc of data.data) {
          lines.push(`- **${loc.name}** (key: \`${loc.key}\`, type: ${loc.type})${loc.country_code ? ` — ${loc.country_code}` : ""}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Targeting Search: Demographics ────────────────────────────────────
  server.registerTool(
    "meta_search_targeting_demographics",
    {
      title: "Search Targeting Demographics",
      description: `Searches for demographic targeting options (job titles, employers, education).

Args:
  - q (string): Search query
  - type (string): adworkposition (job titles), adworkemployer (employers), adeducationschool (schools), adeducationmajor (majors)`,
      inputSchema: z
        .object({
          q: z.string().min(1),
          type: z.enum(["adworkposition", "adworkemployer", "adeducationschool", "adeducationmajor"]),
          limit: z.number().int().min(1).max(100).default(25),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ q, type, limit, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<{ id: string; name: string }>>(
          "/search",
          { type, q, limit }
        );

        if (!data.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(data);
          }
          return { content: [{ type: "text", text: `No results found for "${q}" (${type}).` }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data);
        }

        const lines = [`# ${type}: "${q}" (${data.data.length})`, ""];
        for (const item of data.data) {
          lines.push(`- **${item.name}** (\`${item.id}\`)`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Reach Estimate ────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_reach_estimate",
    {
      title: "Get Reach Estimate",
      description: `Estimates the potential reach for a targeting specification.

Args:
  - ad_account_id (string): Ad account ID
  - targeting_spec (object): Targeting specification (same format as ad set targeting)
  - optimization_goal (string, optional): e.g., REACH, LINK_CLICKS, IMPRESSIONS

Returns: Estimated daily reach and audience size.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          targeting_spec: z.record(z.string(), z.unknown()).describe("Targeting spec object"),
          optimization_goal: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, targeting_spec, optimization_goal, response_format }) => {
      try {
        const params: Record<string, unknown> = {
          targeting_spec: JSON.stringify(targeting_spec),
        };
        if (optimization_goal) params.optimization_goal = optimization_goal;

        const data = await client.get<{ data: { users_lower_bound: number; users_upper_bound: number; estimate_dau?: number; estimate_mau?: number; estimate_ready?: boolean } }>(
          `/${ad_account_id}/reachestimate`,
          params
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const d = data.data;
        const lines = [
          `# Reach Estimate`,
          "",
          `- **Audience Size**: ${formatNumber(d.users_lower_bound)}–${formatNumber(d.users_upper_bound)}`,
          d.estimate_dau ? `- **Daily Active Users**: ~${formatNumber(d.estimate_dau)}` : "",
          d.estimate_mau ? `- **Monthly Active Users**: ~${formatNumber(d.estimate_mau)}` : "",
        ].filter(Boolean);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delivery Estimate ─────────────────────────────────────────────────
  server.registerTool(
    "meta_get_delivery_estimate",
    {
      title: "Get Delivery Estimate",
      description: `Gets delivery estimate for an existing ad set.

Args:
  - adset_id (string): Ad set ID

Returns: Estimated reach bounds (estimate_mau_lower_bound/upper_bound) and estimate_ready flag. The former daily_outcomes_curve, estimate_dau, budget_guardrail, estimate_mau and bid_estimate fields no longer exist on this endpoint.`,
      inputSchema: z
        .object({
          adset_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ adset_id, response_format }) => {
      try {
        const data = await client.get<{ data: unknown[] }>(
          `/${adset_id}/delivery_estimate`,
          // daily_outcomes_curve, budget_guardrail and estimate_dau were removed
          // from Delivery Estimate in Graph API v26.0; estimate_mau and
          // bid_estimate never existed here (bid_estimate deprecated since v3.0).
          { fields: "estimate_mau_lower_bound,estimate_mau_upper_bound,estimate_ready" }
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        return { content: [{ type: "text", text: `# Delivery Estimate for \`${adset_id}\`\n\n${JSON.stringify(data.data, null, 2)}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Ad Account Pixels ────────────────────────────────────────────
  server.registerTool(
    "meta_list_pixels",
    {
      title: "List Ad Account Pixels",
      description: `Lists all Meta Pixels for an ad account.

Args:
  - ad_account_id (string): Ad account ID`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<{
          id: string; name: string; last_fired_time?: string; is_unavailable?: boolean; creation_time?: string;
        }>>(`/${ad_account_id}/adspixels`, {
          fields: "id,name,last_fired_time,is_unavailable,creation_time",
        });

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No pixels found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Meta Pixels (${data.data.length})`, ""];
        for (const px of data.data) {
          lines.push(`## ${px.name} (\`${px.id}\`)`);
          if (px.last_fired_time) lines.push(`- **Last fired**: ${formatDate(px.last_fired_time)}`);
          if (px.creation_time) lines.push(`- **Created**: ${formatDate(px.creation_time)}`);
          lines.push(`- **Status**: ${px.is_unavailable ? "Unavailable" : "Active"}`);
          lines.push("");
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Pixel ──────────────────────────────────────────────────────
  server.registerTool(
    "meta_create_pixel",
    {
      title: "Create Meta Pixel",
      description: `Creates a new Meta Pixel for conversion tracking.

Args:
  - ad_account_id (string): Ad account ID
  - name (string): Pixel name`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          name: z.string().min(1),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, name, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(`/${ad_account_id}/adspixels`, { name });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Pixel created.\n\n- **Pixel ID**: \`${result.id}\`\n- **Name**: ${name}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Pixel Details ──────────────────────────────────────────────────
  server.registerTool(
    "meta_get_pixel",
    {
      title: "Get Meta Pixel Details",
      description: `Gets details for a single Meta Pixel.

Args:
  - pixel_id (string): Pixel ID
  - response_format (optional): "json" or "text"`,
      inputSchema: z
        .object({
          pixel_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ pixel_id, response_format }) => {
      try {
        const data = await client.get<{
          id: string; name: string; code?: string; creation_time?: string;
          is_created_by_business?: boolean; first_party_cookie_status?: string;
          automatic_matching_fields?: string[]; data_use_setting?: string; last_fired_time?: string;
        }>(`/${pixel_id}`, {
          fields: "id,name,code,creation_time,is_created_by_business,first_party_cookie_status,automatic_matching_fields,data_use_setting,last_fired_time",
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Pixel: ${data.name} (\`${data.id}\`)`, ""];
        if (data.creation_time) lines.push(`- **Created**: ${formatDate(data.creation_time)}`);
        if (data.last_fired_time) lines.push(`- **Last fired**: ${formatDate(data.last_fired_time)}`);
        if (data.is_created_by_business !== undefined) lines.push(`- **Created by business**: ${data.is_created_by_business}`);
        if (data.first_party_cookie_status) lines.push(`- **First-party cookie**: ${data.first_party_cookie_status}`);
        if (data.data_use_setting) lines.push(`- **Data use setting**: ${data.data_use_setting}`);
        if (data.automatic_matching_fields?.length) lines.push(`- **Auto-matching fields**: ${data.automatic_matching_fields.join(", ")}`);
        if (data.code) lines.push("", "### Pixel Code", "```html", truncateField(data.code, 2000), "```");
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Pixel Stats ──────────────────────────────────────────────────
  server.registerTool(
    "meta_get_pixel_stats",
    {
      title: "Get Meta Pixel Stats",
      description: `Gets event volume stats for a pixel (critical for verifying pixel is firing).

Args:
  - pixel_id (string): Pixel ID
  - start_time (string, optional): ISO date for start of range
  - end_time (string, optional): ISO date for end of range
  - aggregation (string, optional): one of browser_type, custom_data_field, device_os, device_type, event, host, match_keys, had_pii, pixel_fire, event_detection_method, url, event_value_count, url_by_rule, event_total_counts, event_source, event_processing_results. Common picks: "event" for event-name breakdowns, "device_os" for OS breakdowns, and "url" for URL breakdowns.
  - event (string, optional): Filter to specific event like "Purchase"
  - aggregation_window (string, optional): hour, day, or week
  - top_n (number, optional): Return only the first N rows after Meta ordering`,
      inputSchema: z
        .object({
          pixel_id: z.string(),
          start_time: z.string().optional(),
          end_time: z.string().optional(),
          aggregation: z.enum(["browser_type", "custom_data_field", "device_os", "device_type", "event", "event_detection_method", "event_processing_results", "event_source", "event_total_counts", "event_value_count", "had_pii", "host", "match_keys", "pixel_fire", "url", "url_by_rule"]).default("event"),
          event: z.string().optional(),
          aggregation_window: z.enum(["hour", "day", "week"]).optional(),
          top_n: z.number().int().min(1).max(100).optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ pixel_id, start_time, end_time, aggregation, event, aggregation_window, top_n, response_format }) => {
      try {
        const params: Record<string, string> = { aggregation };
        if (start_time) params.start_time = start_time;
        if (end_time) params.end_time = end_time;
        if (event) params.event = event;
        if (aggregation_window) params.aggregation_window = aggregation_window;

        const data = await client.get<{ data: { timestamp?: string; count?: number; event?: string }[] }>(
          `/${pixel_id}/stats`, params
        );
        const displayedData = top_n ? data.data.slice(0, top_n) : data.data;
        const outputData = { ...data, data: displayedData };

        if (response_format === "json") {
          return jsonDataResult(outputData);
        }

        if (!displayedData.length) {
          return { content: [{ type: "text", text: "No stats found for this pixel." }] };
        }

        const lines = [`# Pixel Stats (\`${pixel_id}\`)`, "", `| Timestamp | Event | Count |`, `|-----------|-------|-------|`];
        for (const row of displayedData) {
          lines.push(`| ${row.timestamp ? formatDate(row.timestamp) : "—"} | ${row.event ?? "—"} | ${row.count ?? 0} |`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Pixel ─────────────────────────────────────────────────────
  server.registerTool(
    "meta_update_pixel",
    {
      title: "Update Meta Pixel",
      description: `Updates pixel settings.

Args:
  - pixel_id (string): Pixel ID
  - name (string, optional): New pixel name
  - first_party_cookie_status (string, optional): "EMPTY", "FIRST_PARTY_COOKIE_ENABLED", or "FIRST_PARTY_COOKIE_DISABLED"
  - automatic_matching_fields (string[], optional): e.g. ["em","ph","fn","ln","ct","st","zp","country","db","ge","external_id"]
  - data_use_setting (string, optional): "EMPTY" or "DATA_USE_SETTING_LDU"`,
      inputSchema: z
        .object({
          pixel_id: z.string(),
          name: z.string().optional(),
          first_party_cookie_status: z.enum(["EMPTY", "FIRST_PARTY_COOKIE_ENABLED", "FIRST_PARTY_COOKIE_DISABLED"]).optional(),
          automatic_matching_fields: z.array(z.string()).optional(),
          data_use_setting: z.enum(["EMPTY", "DATA_USE_SETTING_LDU"]).optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ pixel_id, name, first_party_cookie_status, automatic_matching_fields, data_use_setting, response_format }) => {
      try {
        const body: Record<string, unknown> = {};
        if (name !== undefined) body.name = name;
        if (first_party_cookie_status !== undefined) body.first_party_cookie_status = first_party_cookie_status;
        if (automatic_matching_fields !== undefined) body.automatic_matching_fields = automatic_matching_fields;
        if (data_use_setting !== undefined) body.data_use_setting = data_use_setting;

        const result = await client.post<{ success: boolean }>(`/${pixel_id}`, body);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Pixel \`${pixel_id}\` updated successfully.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );


  // ─── Share Pixel ──────────────────────────────────────────────────────
  server.registerTool(
    "meta_share_pixel",
    {
      title: "Share Meta Pixel",
      description: `Shares a pixel with another ad account.

Args:
  - pixel_id (string): Pixel ID
  - ad_account_id (string): Target ad account ID
  - business_id (string): Business ID`,
      inputSchema: z
        .object({
          pixel_id: z.string(),
          ad_account_id: z.string(),
          business_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ pixel_id, ad_account_id, business_id, response_format }) => {
      try {
        const result = await client.post<{ success: boolean }>(`/${pixel_id}/shared_accounts`, {
          account_id: ad_account_id,
          business: business_id,
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Pixel \`${pixel_id}\` shared with ad account \`${ad_account_id}\`.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // meta_get_pixel_events removed: GET /{pixel_id}/test_events does not exist
  // in current Graph API versions (returns #2500 Unknown path components).
  // Use meta_test_conversion_events with a test_event_code to verify event
  // delivery, or view recent events in Events Manager > Test Events.

  // ─── List Custom Conversions ───────────────────────────────────────────
  server.registerTool(
    "meta_list_custom_conversions",
    {
      title: "List Custom Conversions",
      description: `Lists custom conversions for an ad account.

Args:
  - ad_account_id (string): Ad account ID`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<CustomConversionRecord>>(`/${ad_account_id}/customconversions`, {
          fields: "id,name,pixel,custom_event_type,rule,creation_time",
        });
        const parsedData = parseCustomConversionRules(data);

        if (!parsedData.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(parsedData);
          }
          return { content: [{ type: "text", text: "No custom conversions found." }] };
        }

        if (response_format === "json") {
          return jsonDataResult(parsedData);
        }

        const lines = [`# Custom Conversions (${parsedData.data.length})`, ""];
        for (const cc of parsedData.data) {
          lines.push(`## ${cc.name} (\`${cc.id}\`)`);
          if (cc.custom_event_type) lines.push(`- **Event type**: ${cc.custom_event_type}`);
          if (cc.pixel?.id) lines.push(`- **Pixel**: \`${cc.pixel.id}\``);
          if (cc.creation_time) lines.push(`- **Created**: ${formatDate(cc.creation_time)}`);
          lines.push("");
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Custom Conversion ──────────────────────────────────────────
  server.registerTool(
    "meta_create_custom_conversion",
    {
      title: "Create Custom Conversion",
      description: `Creates a custom conversion for tracking specific actions.

Args:
  - ad_account_id (string): Ad account ID
  - name (string): Conversion name
  - pixel_id (string): Pixel ID to associate with
  - custom_event_type (string): Event type — CONTENT_VIEW, SEARCH, ADD_TO_CART, ADD_TO_WISHLIST, INITIATED_CHECKOUT, ADD_PAYMENT_INFO, PURCHASE, LEAD, COMPLETE_REGISTRATION, OTHER
  - rule (string): URL rule as JSON (e.g., {"url":{"i_contains":"thank-you"}})`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          name: z.string().min(1),
          pixel_id: z.string(),
          custom_event_type: z.enum(["CONTENT_VIEW", "SEARCH", "ADD_TO_CART", "ADD_TO_WISHLIST", "INITIATED_CHECKOUT", "ADD_PAYMENT_INFO", "PURCHASE", "LEAD", "COMPLETE_REGISTRATION", "OTHER"]),
          rule: z.string().describe("URL rule as JSON string"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, name, pixel_id, custom_event_type, rule, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(`/${ad_account_id}/customconversions`, {
          name, pixel_id, custom_event_type, rule,
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Custom conversion created.\n\n- **ID**: \`${result.id}\`\n- **Name**: ${name}\n- **Event**: ${custom_event_type}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Saved Audiences ──────────────────────────────────────────────
  server.registerTool(
    "meta_list_saved_audiences",
    {
      title: "List Saved Audiences",
      description: `Lists saved audiences (targeting presets) for an ad account.

Args:
  - ad_account_id (string): Ad account ID`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          limit: z.number().int().min(1).max(100).default(25),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, limit, after, response_format }) => {
      try {
        const params: Record<string, unknown> = {
          fields: "id,name,targeting,approximate_count_lower_bound,approximate_count_upper_bound",
          limit,
        };
        if (after) params.after = after;

        const data = await client.get<MetaPaginatedResponse<{
          id: string; name: string; approximate_count_lower_bound?: number; approximate_count_upper_bound?: number; targeting?: Record<string, unknown>;
        }>>(`/${ad_account_id}/saved_audiences`, params);

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No saved audiences found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Saved Audiences (${data.data.length})`, ""];
        for (const aud of data.data) {
          lines.push(`- **${aud.name}** (\`${aud.id}\`)${aud.approximate_count_lower_bound != null && aud.approximate_count_upper_bound != null ? ` — ~${formatNumber(aud.approximate_count_lower_bound)}–${formatNumber(aud.approximate_count_upper_bound)} people` : ""}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Ad Rules ─────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_ad_rules",
    {
      title: "List Automated Ad Rules",
      description: `Lists automated rules for an ad account.

Args:
  - ad_account_id (string): Ad account ID`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<{
          id: string; name: string; status: string; evaluation_spec?: Record<string, unknown>; execution_spec?: Record<string, unknown>;
        }>>(`/${ad_account_id}/adrules_library`, {
          fields: "id,name,status,evaluation_spec,execution_spec",
        });

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No ad rules found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Automated Ad Rules (${data.data.length})`, ""];
        for (const rule of data.data) {
          lines.push(`- **${rule.name}** (\`${rule.id}\`) — Status: ${rule.status}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Ad Labels ────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_ad_labels",
    {
      title: "List Ad Labels",
      description: `Lists ad labels for an ad account. Labels help organize campaigns, ad sets, and ads.

Args:
  - ad_account_id (string): Ad account ID
  - limit (number): Max results (default 25)
  - after (string, optional): Pagination cursor
  - include_system_labels (boolean): Include Meta-generated placement_asset_* labels (default false)`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          limit: z.number().int().min(1).max(100).default(25),
          after: z.string().optional(),
          include_system_labels: z.boolean().default(false),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, limit, after, include_system_labels, response_format }) => {
      try {
        const params: Record<string, unknown> = {
          fields: "id,name,created_time",
          limit,
        };
        if (after) params.after = after;

        const data = await client.get<MetaPaginatedResponse<{
          id: string; name: string; created_time?: string;
        }>>(`/${ad_account_id}/adlabels`, params);
        const labels = include_system_labels
          ? data.data
          : data.data.filter((label) => !isSystemGeneratedAdLabel(label));

        if (!labels.length) {
          if (response_format === "json") {
            return jsonDataResult(data, labels);
          }
          return { content: [{ type: "text", text: "No ad labels found." }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data, labels);
        }

        const lines = [`# Ad Labels (${labels.length})`, ""];
        for (const label of labels) {
          lines.push(`- **${label.name}** (\`${label.id}\`)${label.created_time ? ` — Created: ${formatDate(label.created_time)}` : ""}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Ad Label ───────────────────────────────────────────────────
  server.registerTool(
    "meta_create_ad_label",
    {
      title: "Create Ad Label",
      description: `Creates a label for organizing ads, ad sets, or campaigns.

Args:
  - ad_account_id (string): Ad account ID
  - name (string): Label name`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          name: z.string().min(1),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, name, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(`/${ad_account_id}/adlabels`, { name });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Label created.\n\n- **ID**: \`${result.id}\`\n- **Name**: ${name}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Ad Videos ────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_ad_videos",
    {
      title: "List Ad Videos",
      description: `Lists videos in an ad account's video library.

Args:
  - ad_account_id (string): Ad account ID
  - limit (number): Max results (default 20)
  - thumbnails_limit (number): Number of thumbnails per video to request (0 omits thumbnails, default 1)`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          limit: z.number().int().min(1).max(100).default(20),
          after: z.string().optional(),
          thumbnails_limit: z.number().int().min(0).max(20).default(1),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, limit, after, thumbnails_limit, response_format }) => {
      try {
        const fields = ["id", "title", "length", "created_time", "updated_time"];
        if (thumbnails_limit > 0) {
          fields.push(`thumbnails.limit(${thumbnails_limit}){uri,width,height,scale,is_preferred}`);
        }
        fields.push("permalink_url");

        const params: Record<string, unknown> = {
          fields: fields.join(","),
          limit,
        };
        if (after) params.after = after;

        const data = trimAdVideoThumbnails(
          await client.get<MetaPaginatedResponse<AdVideoRecord>>(`/${ad_account_id}/advideos`, params),
          thumbnails_limit
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No ad videos found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Ad Videos (${data.data.length})`, ""];
        for (const v of data.data) {
          lines.push(`- **${v.title ?? "Untitled"}** (\`${v.id}\`)${v.length ? ` — ${Math.round(v.length)}s` : ""}${v.created_time ? ` | ${formatDate(v.created_time)}` : ""}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Upload Ad Video ───────────────────────────────────────────────────
  server.registerTool(
    "meta_upload_ad_video",
    {
      title: "Upload Ad Video",
      description: `Uploads a video to an ad account's video library for use in creatives.

Args:
  - ad_account_id (string): Ad account ID
  - file_url (string): Public URL of video file
  - title (string, optional): Video title
  - description (string, optional): Video description`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          file_url: z.string().url(),
          title: z.string().optional(),
          description: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, file_url, title, description, response_format }) => {
      try {
        const fields: Record<string, unknown> = { file_url };
        if (title) fields.title = title;
        if (description) fields.description = description;

        const result = await client.post<{ id: string }>(`/${ad_account_id}/advideos`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Video uploaded.\n\n- **Video ID**: \`${result.id}\`` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Chunked Video Upload (Resumable) ────────────────────────────────────
  server.registerTool(
    "meta_start_video_upload",
    {
      title: "Start Chunked Video Upload",
      description: `Starts a chunked upload session for a large video file (step 1 of 3).

For videos uploaded from a local file in chunks — use when the file is too large for meta_upload_ad_video's file_url flow, or when uploading bytes directly.

Args:
  - ad_account_id (string): Ad account ID
  - file_size (number): Total file size in bytes

Returns video_id, upload_session_id, and the first chunk's byte range (start_offset/end_offset).`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          file_size: z.number().int().positive().describe("Total file size in bytes"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, file_size, response_format }) => {
      try {
        const result = await client.post<{
          video_id: string;
          upload_session_id: string;
          start_offset: string;
          end_offset: string;
        }>(`/${ad_account_id}/advideos`, {
          upload_phase: "start",
          file_size,
        });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return {
          content: [{
            type: "text",
            text:
              `Upload session started.\n\n` +
              `- **Video ID**: \`${result.video_id}\`\n` +
              `- **Session ID**: \`${result.upload_session_id}\`\n` +
              `- **First chunk**: bytes ${result.start_offset}–${result.end_offset}\n\n` +
              `Next: meta_upload_video_chunk with these IDs until start_offset reaches file_size, then meta_finish_video_upload.`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_upload_video_chunk",
    {
      title: "Upload Video Chunk",
      description: `Uploads one chunk of a video file (step 2 of 3, repeat until done).

Args:
  - ad_account_id (string): Ad account ID
  - upload_session_id (string): From meta_start_video_upload
  - start_offset (number): Byte offset where this chunk starts (from previous response)
  - chunk_base64 (string): The chunk bytes, base64-encoded

Returns the next chunk's start_offset/end_offset. When start_offset >= file_size, call meta_finish_video_upload.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          upload_session_id: z.string(),
          start_offset: z.number().int().min(0),
          chunk_base64: z.string().min(1).describe("Chunk bytes, base64-encoded"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, upload_session_id, start_offset, chunk_base64, response_format }) => {
      try {
        const chunk = Buffer.from(chunk_base64, "base64");
        if (!chunk.length) {
          return { content: [{ type: "text", text: "Error: chunk_base64 decoded to 0 bytes." }], isError: true };
        }
        const result = await client.postMultipart<{
          start_offset?: string;
          end_offset?: string;
          video_id?: string;
        }>(
          `/${ad_account_id}/advideos`,
          {
            upload_phase: "transfer",
            upload_session_id,
            start_offset: String(start_offset),
          },
          "video_file_chunk",
          "chunk.bin",
          chunk
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        const next = result.start_offset ?? "?";
        const end = result.end_offset ?? "?";
        return {
          content: [{
            type: "text",
            text: `Chunk uploaded.\n\n- **Next chunk**: bytes ${next}–${end}\n- When start_offset reaches the file size, call meta_finish_video_upload.`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_finish_video_upload",
    {
      title: "Finish Video Upload",
      description: `Completes a chunked video upload (step 3 of 3).

Args:
  - ad_account_id (string): Ad account ID
  - video_id (string): From meta_start_video_upload
  - upload_session_id (string, optional): Session ID if required
  - title / description (string, optional): Video metadata

Returns the created video object. Video processing continues asynchronously — check status via meta_list_ad_videos.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          video_id: z.string(),
          upload_session_id: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, video_id, upload_session_id, title, description, response_format }) => {
      try {
        const fields: Record<string, unknown> = {
          upload_phase: "finish",
          video_id,
        };
        if (upload_session_id) fields.upload_session_id = upload_session_id;
        if (title) fields.title = title;
        if (description) fields.description = description;
        const result = await client.post<Record<string, unknown>>(`/${ad_account_id}/advideos`, fields);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Video upload finished.\n\n- **Video ID**: \`${result.id ?? video_id}\`` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Ad Account Activity Log ───────────────────────────────────────
  server.registerTool(
    "meta_get_ad_account_activity",
    {
      title: "Get Ad Account Activity Log",
      description: `Gets the activity/change log for an ad account — who changed budgets, status, targeting, or creatives, including Meta system-generated changes. Mirrors the Ads Manager campaign history page.

Args:
  - ad_account_id (string): Ad account ID
  - limit (number): Max results (default 25, up to 100)
  - object_id (string, optional): Only entries for this campaign/ad set/ad/creative ID (exact match on the changed object)
  - user_id (string, optional): Only entries by this actor ID (use actor_id values from previous entries)
  - event_category (string, optional): One of: account, ad, ad_set, audience, bid, budget, campaign, date, status, targeting, ad_keywords
  - since (string, optional): Start date YYYY-MM-DD
  - until (string, optional): End date YYYY-MM-DD
  - after (string, optional): Pagination cursor

Returns entries newest-first with translated event labels, actor, object, application, timestamp, and parsed old/new change details. Filtering by object/user/category is applied client-side over the account's history.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          limit: z.number().int().min(1).max(100).default(25),
          object_id: z.string().optional().describe("Only entries for this object ID"),
          user_id: z.string().optional().describe("Only entries by this actor ID"),
          event_category: z.enum(["account", "ad", "ad_set", "audience", "bid", "budget", "campaign", "date", "status", "targeting", "ad_keywords"]).optional(),
          since: z.string().optional(),
          until: z.string().optional(),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, limit, object_id, user_id, event_category, since, until, after, response_format }) => {
      try {
        // Translated labels for the most common event types, mirroring Ads
        // Manager's history phrasing. Unknown types fall back to the raw code.
        const EVENT_LABELS: Record<string, string> = {
          ad_account_billing_charge: "Billing charge",
          ad_account_billing_charge_failed: "Billing charge failed",
          ad_account_billing_chargeback: "Billing chargeback",
          ad_account_billing_chargeback_reversal: "Chargeback reversed",
          ad_account_billing_decline: "Card declined",
          ad_account_billing_update_payment_method: "Payment method updated",
          ad_account_add_user_to_role: "User added to account",
          ad_account_remove_user_from_role: "User removed from account",
          ad_account_update_status: "Account status changed",
          ad_reviewed: "Ad reviewed",
          ad_reviewed_downgraded: "Ad review: approved with limitations",
          ad_favorite: "Ad marked as favorite",
          campaign_created: "Campaign created",
          campaign_updated: "Campaign updated",
          campaign_deleted: "Campaign deleted",
          adset_created: "Ad set created",
          adset_updated: "Ad set updated",
          adset_deleted: "Ad set deleted",
          ad_created: "Ad created",
          ad_updated: "Ad updated",
          ad_deleted: "Ad deleted",
          create_audience: "Audience created",
          update_audience: "Audience updated",
          delete_audience: "Audience deleted",
          campaign_bid_update: "Campaign bid changed",
          campaign_budget_update: "Campaign budget changed",
          campaign_run_status_update: "Campaign status changed",
          adset_bid_update: "Ad set bid changed",
          adset_budget_update: "Ad set budget changed",
          adset_run_status_update: "Ad set status changed",
          adset_targeting_update: "Ad set targeting changed",
          adset_schedule_update: "Ad set schedule changed",
          ad_bid_update: "Ad bid changed",
          ad_run_status_update: "Ad status changed",
          ad_creative_update: "Ad creative changed",
          budget_saver: "Budget saver applied",
          update_campaign_run_status: "Campaign status changed",
          update_campaign_budget: "Campaign budget changed",
          update_campaign_bid_strategy: "Campaign bid strategy changed",
          update_campaign_schedule: "Campaign schedule changed",
          update_ad_set_run_status: "Ad set status changed",
          update_ad_set_budget: "Ad set budget changed",
          update_ad_set_bid_adjustments: "Ad set bid changed",
          update_ad_set_targeting: "Ad set targeting changed",
          update_ad_set_schedule: "Ad set schedule changed",
          update_ad_set_optimization_goal: "Ad set optimization goal changed",
          update_ad_run_status: "Ad status changed",
          update_ad_creative: "Ad creative changed",
          add_images: "Images added",
          edit_images: "Images edited",
          delete_images: "Images deleted",
          add_videos: "Videos added",
          edit_videos: "Videos edited",
          delete_videos: "Videos deleted",
          create_campaign_group: "Campaign created",
          create_ad_set_group: "Ad set created",
          create_ad_group: "Ad created",
        };
        // Maps official categories to event_type matchers (prefix or exact).
        const isAdSet = (et: string) => et.includes("ad_set") || et.startsWith("adset");
        const CATEGORY_MATCH: Record<string, (et: string) => boolean> = {
          account: (et) => et.includes("account"),
          ad: (et) => (/(^|_)ad(_|$)/.test(et) || et.includes("creative") || et.includes("image") || et.includes("video")) && !isAdSet(et) && !et.includes("account") && !et.includes("audience"),
          ad_set: isAdSet,
          audience: (et) => et.includes("audience"),
          bid: (et) => et.includes("bid"),
          budget: (et) => et.includes("budget"),
          campaign: (et) => et.includes("campaign"),
          date: (et) => et.includes("schedule") || et.includes("date"),
          status: (et) => et.includes("run_status") || et.includes("status"),
          targeting: (et) => et.includes("targeting"),
          ad_keywords: (et) => et.includes("keyword"),
        };

        interface ActivityEntry {
          event_type: string;
          event_time: string;
          actor_id?: string;
          actor_name?: string;
          object_id?: string;
          object_name?: string;
          object_type?: string;
          application_name?: string;
          extra_data?: string;
        }

        // Client-side filtering needs enough raw entries: fetch pages until we
        // collect `limit` matches or run out (capped to avoid runaway scans).
        const needsFilter = !!(object_id || user_id || event_category);
        const matches: ActivityEntry[] = [];
        let cursor: string | undefined = after;
        let scanned = 0;
        const MAX_PAGES = 8;
        let lastPaging: MetaPaginatedResponse<ActivityEntry>["paging"] | undefined;

        for (let page = 0; page < MAX_PAGES; page++) {
          const params: Record<string, unknown> = {
            limit: needsFilter ? 100 : limit,
            fields: "event_type,event_time,actor_id,actor_name,object_id,object_name,object_type,application_name,extra_data",
          };
          if (since) params.since = since;
          if (until) params.until = until;
          if (cursor) params.after = cursor;

          const data = await client.get<MetaPaginatedResponse<ActivityEntry>>(
            `/${ad_account_id}/activities`,
            params
          );
          lastPaging = data.paging;
          if (!data.data?.length) break;
          scanned += data.data.length;

          for (const entry of data.data) {
            if (object_id && entry.object_id !== object_id) continue;
            if (user_id && entry.actor_id !== user_id) continue;
            if (event_category) {
              const matcher = CATEGORY_MATCH[event_category];
              if (matcher && !matcher(entry.event_type ?? "")) continue;
            }
            matches.push(entry);
            if (matches.length >= limit) break;
          }
          if (matches.length >= limit) break;
          const next = data.paging?.cursors?.after;
          if (!next || data.data.length === 0) break;
          cursor = next;
          if (!needsFilter) break;
        }

        if (!matches.length) {
          return { content: [{ type: "text", text: "No activity found matching the filters." }] };
        }

        const decorate = (entry: ActivityEntry) => ({
          ...entry,
          event_label: EVENT_LABELS[entry.event_type] ?? entry.event_type,
          extra_parsed: (() => {
            if (!entry.extra_data) return undefined;
            try { return JSON.parse(entry.extra_data); } catch { return undefined; }
          })(),
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(matches.map(decorate), null, 2) }] };
        }

        const lines = [`# Ad Account Activity (${matches.length}${needsFilter ? ` of ${scanned} scanned` : ""})`, ""];
        for (const entry of matches) {
          const label = EVENT_LABELS[entry.event_type] ?? entry.event_type;
          const actor = entry.actor_name ?? entry.actor_id ?? "unknown";
          const obj = entry.object_name ? ` — ${entry.object_name}` : "";
          lines.push(`## ${label}`);
          lines.push(`- **By**: ${actor}${entry.application_name ? ` via ${entry.application_name}` : ""} · ${formatDate(entry.event_time)}${obj}`);
          if (entry.extra_data) {
            try {
              const extra = JSON.parse(entry.extra_data);
              const parts: string[] = [];
              for (const key of ["new_value", "old_value"]) {
                if (extra[key] !== undefined) {
                  const v = typeof extra[key] === "object" ? JSON.stringify(extra[key]) : String(extra[key]);
                  parts.push(key === "new_value" ? `new: ${truncateField(v, 80)}` : `was: ${truncateField(v, 80)}`);
                }
              }
              if (parts.length) {
                lines.push(`- **Change**: ${parts.join(" · ")}`);
              } else {
                const compact = truncateField(JSON.stringify(extra), 100);
                if (compact !== "{}") lines.push(`- **Details**: ${compact}`);
              }
            } catch { /* extra_data not JSON — skip */ }
          }
          lines.push("");
        }
        const nextCursor = lastPaging?.cursors?.after;
        if (nextCursor) lines.push(buildPaginationNote(matches.length, nextCursor));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "activities") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Ad Account Details ────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad_account",
    {
      title: "Get Ad Account Details",
      description: `Gets detailed information about a specific ad account.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, response_format }) => {
      try {
        const data = await client.get<AdAccount>(`/${ad_account_id}`, {
          fields: AD_ACCOUNT_FIELDS,
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const statusMap: Record<number, string> = { 1: "Active", 2: "Disabled", 3: "Unsettled", 7: "Pending Review", 8: "Pending Closure", 9: "In Grace Period", 100: "Closed", 101: "Any Active", 201: "Any Closed" };
        const lines = [
          `# ${data.name ?? "Ad Account"}`,
          "",
          `- **ID**: \`${data.id}\``,
          `- **Account ID**: ${data.account_id}`,
          `- **Status**: ${statusMap[data.account_status ?? 0] ?? `Unknown (${data.account_status})`}`,
          `- **Currency**: ${data.currency}`,
          `- **Timezone**: ${data.timezone_name}`,
          data.amount_spent ? `- **Total Spent**: ${formatBudget(data.amount_spent, undefined, data.currency)}` : "",
          data.balance ? `- **Balance**: ${formatBudget(data.balance, undefined, data.currency)}` : "",
          data.spend_cap ? `- **Spend Cap**: ${formatBudget(data.spend_cap, undefined, data.currency)}` : "",
          data.business ? `- **Business**: ${data.business.name} (\`${data.business.id}\`)` : "",
        ].filter(Boolean);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Opportunity Score ─────────────────────────────────────────────────
  server.registerTool(
    "meta_get_opportunity_score",
    {
      title: "Get Opportunity Score & Recommendations",
      description: `Gets the ad account's opportunity score (0-100) plus Meta's recommendations to improve ad performance.

The score reflects how well the account follows Meta's best practices; higher is better. The recommendations list is the subset supported by the Marketing API — Ads Manager may show additional items.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, response_format }) => {
      try {
        const data = await client.get<{
          id: string;
          opportunity_score?: number;
          recommendations?: {
            data?: Array<{
              recommendations?: Array<{
                type?: string;
                recommendation_stage?: string;
                recommendation_time?: string;
                url?: string;
                object_ids?: string[];
                recommendation_content?: {
                  body?: string;
                  lift_estimate?: string;
                  opportunity_score_lift?: string;
                };
              }>;
            }>;
          };
        }>(`/${ad_account_id}`, { fields: "id,opportunity_score,recommendations" });

        const recs = (data.recommendations?.data ?? []).flatMap((g) => g.recommendations ?? []);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify({ opportunity_score: data.opportunity_score ?? null, recommendations: recs }, null, 2) }] };
        }

        const lines = [
          `# Opportunity Score: ${data.opportunity_score ?? "N/A"}/100`,
          "",
          `**${recs.length} recommendation${recs.length === 1 ? "" : "s"}**`,
          "",
        ];
        for (const r of recs) {
          const content = r.recommendation_content;
          lines.push(`## ${content?.lift_estimate ?? r.type ?? "Recommendation"}`);
          if (content?.body) lines.push(content.body);
          if (content?.opportunity_score_lift) lines.push(`- **Score lift**: +${content.opportunity_score_lift}`);
          if (r.type) lines.push(`- **Type**: ${r.type}`);
          if (r.recommendation_stage) lines.push(`- **Stage**: ${r.recommendation_stage}`);
          if (r.object_ids?.length) lines.push(`- **Objects**: ${r.object_ids.map((id) => `\`${id}\``).join(", ")}`);
          if (r.url) lines.push(`- **Link**: ${r.url}`);
          lines.push("");
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "opportunity score") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Single Ad Set ─────────────────────────────────────────────────
  server.registerTool(
    "meta_get_adset",
    {
      title: "Get Ad Set Details",
      description: `Gets detailed information about a specific ad set.

Args:
  - adset_id (string): Ad set ID`,
      inputSchema: z
        .object({
          adset_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ adset_id, response_format }) => {
      try {
        const data = await client.get<AdSet>(`/${adset_id}`, { fields: ADSET_FIELDS });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [
          `# Ad Set: ${data.name}`,
          "",
          `- **ID**: \`${data.id}\``,
          `- **Campaign**: \`${data.campaign_id}\``,
          `- **Status**: ${data.effective_status ?? data.status}`,
          `- **Budget**: ${formatBudget(data.daily_budget, data.lifetime_budget)}`,
          data.billing_event ? `- **Billing**: ${data.billing_event}` : "",
          data.optimization_goal ? `- **Optimization**: ${data.optimization_goal}` : "",
          data.start_time ? `- **Start**: ${formatDate(data.start_time)}` : "",
          data.end_time ? `- **End**: ${formatDate(data.end_time)}` : "",
          data.targeting ? `- **Targeting**: ${truncateField(JSON.stringify(data.targeting), 200)}` : "",
        ].filter(Boolean);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Single Ad ─────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad",
    {
      title: "Get Ad Details",
      description: `Gets detailed information about a specific ad.

Args:
  - ad_id (string): Ad ID`,
      inputSchema: z
        .object({
          ad_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_id, response_format }) => {
      try {
        const data = await client.get<Ad>(`/${ad_id}`, { fields: AD_FIELDS });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [
          `# Ad: ${data.name}`,
          "",
          `- **ID**: \`${data.id}\``,
          `- **Ad Set**: \`${data.adset_id}\``,
          `- **Campaign**: \`${data.campaign_id}\``,
          `- **Status**: ${data.effective_status ?? data.status}`,
          data.creative?.id ? `- **Creative**: \`${data.creative.id}\`` : "",
          data.preview_shareable_link ? `- **Preview**: ${data.preview_shareable_link}` : "",
          data.created_time ? `- **Created**: ${formatDate(data.created_time)}` : "",
        ].filter(Boolean);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Single Creative ───────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad_creative",
    {
      title: "Get Ad Creative Details",
      description: `Gets detailed information about a specific ad creative.

Args:
  - creative_id (string): Creative ID`,
      inputSchema: z
        .object({
          creative_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ creative_id, response_format }) => {
      try {
        const data = await client.get<AdCreative>(`/${creative_id}`, { fields: CREATIVE_FIELDS });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [
          `# Creative: ${data.name ?? "Unnamed"}`,
          "",
          `- **ID**: \`${data.id}\``,
          data.title ? `- **Title**: ${data.title}` : "",
          data.body ? `- **Body**: ${data.body}` : "",
          data.image_url ? `- **Image**: ${data.image_url}` : "",
          data.object_story_id ? `- **Story ID**: \`${data.object_story_id}\`` : "",
          data.object_type ? `- **Type**: ${data.object_type}` : "",
          data.status ? `- **Status**: ${data.status}` : "",
        ].filter(Boolean);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Ad Rule ────────────────────────────────────────────────────
  server.registerTool(
    "meta_create_ad_rule",
    {
      title: "Create Automated Ad Rule",
      description: `Creates an automated rule for managing ads, ad sets, or campaigns.

Args:
  - ad_account_id (string): Ad account ID
  - name (string): Rule name
  - evaluation_spec (object): Conditions that trigger the rule (e.g., {"evaluation_type":"TRIGGER","trigger":{"type":"STATS_CHANGE","field":"cost_per_result","value":"5.00","operator":"GREATER_THAN"}})
  - execution_spec (object): Actions to take (e.g., {"execution_type":"PAUSE"})
  - schedule_spec (object, optional): When to evaluate (e.g., {"schedule_type":"DAILY"})`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          name: z.string().min(1),
          evaluation_spec: z.record(z.string(), z.unknown()),
          execution_spec: z.record(z.string(), z.unknown()),
          schedule_spec: z.record(z.string(), z.unknown()).optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, name, evaluation_spec, execution_spec, schedule_spec, response_format }) => {
      try {
        const fields: Record<string, unknown> = { name, evaluation_spec, execution_spec };
        if (schedule_spec) fields.schedule_spec = schedule_spec;

        const result = await client.post<{ id: string }>(`/${ad_account_id}/adrules_library`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Ad rule created.\n\n- **Rule ID**: \`${result.id}\`\n- **Name**: ${name}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Ad Rule ────────────────────────────────────────────────────
  server.registerTool(
    "meta_delete_ad_rule",
    {
      title: "Delete Automated Ad Rule",
      description: `Deletes an automated ad rule.

Args:
  - rule_id (string): Ad rule ID`,
      inputSchema: z
        .object({ rule_id: z.string() })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ rule_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${rule_id}`);
        return {
          content: [{ type: "text", text: result.success ? `Rule \`${rule_id}\` deleted.` : `Failed to delete rule.` }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Ad Images ────────────────────────────────────────────────────
  server.registerTool(
    "meta_list_ad_images",
    {
      title: "List Ad Images",
      description: `Lists images in an ad account's image library.

Args:
  - ad_account_id (string): Ad account ID
  - limit (number): Max results (default 25)`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          limit: z.number().int().min(1).max(100).default(25),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, limit, after, response_format }) => {
      try {
        const params: Record<string, unknown> = {
          fields: "id,hash,name,url,width,height,created_time",
          limit,
        };
        if (after) params.after = after;

        const data = await client.get<MetaPaginatedResponse<{
          id: string; hash: string; name?: string; url?: string; width?: number; height?: number; created_time?: string;
        }>>(`/${ad_account_id}/adimages`, params);

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No ad images found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const nextCursor = data.paging?.cursors?.after;
        const lines = [`# Ad Images (${data.data.length})`, ""];
        for (const img of data.data) {
          lines.push(`- **${img.name ?? "Unnamed"}** (hash: \`${img.hash}\`)${img.width ? ` — ${img.width}x${img.height}` : ""}${img.created_time ? ` | ${formatDate(img.created_time)}` : ""}`);
        }
        if (nextCursor) lines.push(buildPaginationNote(data.data.length, nextCursor));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "images") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Browse Targeting Categories ───────────────────────────────────────
  server.registerTool(
    "meta_browse_targeting_categories",
    {
      title: "Browse Targeting Categories",
      description: `Browses all available targeting category types for ad targeting.

Args:
  - type (string): Category type — adTargetingCategory, adcountry, adlocale, adlanguage
  - limit (number): Max results (default 25)
  - after (string, optional): Pagination cursor`,
      inputSchema: z
        .object({
          type: z.enum(["adTargetingCategory", "adcountry", "adlocale"]).default("adTargetingCategory"),
          class: z.enum(["interests", "behaviors", "demographics", "life_events", "industries", "income", "family_statuses", "user_device", "user_os"]).optional().describe("Sub-class filter (for adTargetingCategory)"),
          limit: z.number().int().min(1).max(100).default(25),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ type, class: subclass, limit, after, response_format }) => {
      try {
        const localCursorOffset = parseLocalTargetingCursor(after);
        const params: Record<string, unknown> = { type, limit };
        if (subclass) params.class = subclass;
        if (after && localCursorOffset === null) params.after = after;

        const data = paginateTargetingCategories(
          await client.get<MetaPaginatedResponse<TargetingCategoryRecord>>("/search", params),
          limit,
          after
        );

        if (!data.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(data);
          }
          return { content: [{ type: "text", text: "No targeting categories found." }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data);
        }

        const lines = [`# Targeting Categories: ${type}${subclass ? ` (${subclass})` : ""} (${data.data.length})`, ""];
        for (const cat of data.data.slice(0, 50)) {
          lines.push(`- **${cat.name}** (\`${cat.id}\`)${cat.path?.length ? ` — ${cat.path.join(" > ")}` : ""}${cat.audience_size ? ` | ~${formatNumber(cat.audience_size)}` : ""}`);
        }
        if (data.data.length > 50) lines.push(`\n_...and ${data.data.length - 50} more_`);
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "categories") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create Saved Audience ─────────────────────────────────────────────
  server.registerTool(
    "meta_create_saved_audience",
    {
      title: "Create Saved Audience",
      description: `Creates a saved audience (reusable targeting preset) for an ad account.

Args:
  - ad_account_id (string): Ad account ID
  - name (string): Audience name
  - targeting (object): Targeting spec object`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          name: z.string().min(1),
          targeting: z.record(z.string(), z.unknown()).describe("Targeting specification"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, name, targeting, response_format }) => {
      try {
        const result = await client.post<{ id: string }>(`/${ad_account_id}/saved_audiences`, { name, targeting });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return { content: [{ type: "text", text: `Saved audience created.\n\n- **ID**: \`${result.id}\`\n- **Name**: ${name}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Saved Audience ─────────────────────────────────────────────
  server.registerTool(
    "meta_delete_saved_audience",
    {
      title: "Delete Saved Audience",
      description: `Deletes a saved audience.

Args:
  - audience_id (string): Saved audience ID`,
      inputSchema: z
        .object({ audience_id: z.string() })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ audience_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${audience_id}`);
        return {
          content: [{ type: "text", text: result.success ? `Saved audience \`${audience_id}\` deleted.` : "Failed to delete." }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Business Assets ─────────────────────────────────────────────────
  server.registerTool(
    "meta_list_business_assets",
    {
      title: "List Business Manager Assets",
      description: `Lists assets (pages, ad accounts, Instagram accounts, pixels) for a Business Manager.

Args:
  - business_id: Business Manager ID
  - asset_type: "owned_pages", "owned_ad_accounts", "owned_instagram_accounts", "owned_pixels"
  - limit (optional, default 25): Max results

Returns asset details including IDs, names, and type-specific metadata.`,
      inputSchema: z
        .object({
          business_id: z.string().describe("Business Manager ID"),
          asset_type: z.enum(["owned_pages", "owned_ad_accounts", "owned_instagram_accounts", "owned_pixels"]).describe("Type of assets to list"),
          limit: z.number().int().min(1).max(100).default(25),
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
    async ({ business_id, asset_type, limit, response_format }) => {
      try {
        const fieldsByType: Record<string, string> = {
          owned_pages: "id,name,category,fan_count",
          owned_ad_accounts: "id,name,account_status,currency",
          owned_instagram_accounts: "id,username,name,followers_count",
          owned_pixels: "id,name,creation_time",
        };

        const data = await client.get<MetaPaginatedResponse<Record<string, unknown>>>(
          `/${business_id}/${asset_type}`,
          { fields: fieldsByType[asset_type], limit }
        );

        if (!data.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(data);
          }
          return { content: [{ type: "text", text: `No ${asset_type.replace("owned_", "")} found.` }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data);
        }

        const label = asset_type.replace("owned_", "").replace(/_/g, " ");
        const lines = [`# Business ${label} (${data.data.length})`, ""];
        for (const item of data.data) {
          const name = (item.name ?? item.username ?? "Unnamed") as string;
          lines.push(`## ${name} (\`${item.id}\`)`);
          if (asset_type === "owned_pages") {
            lines.push(`- **Category**: ${item.category ?? "N/A"}`);
            if (item.fan_count != null) lines.push(`- **Fans**: ${formatNumber(item.fan_count as string)}`);
          } else if (asset_type === "owned_ad_accounts") {
            lines.push(`- **Status**: ${item.account_status}`);
            lines.push(`- **Currency**: ${item.currency ?? "N/A"}`);
          } else if (asset_type === "owned_instagram_accounts") {
            if (item.username) lines.push(`- **Username**: @${item.username}`);
            if (item.followers_count != null) lines.push(`- **Followers**: ${formatNumber(item.followers_count as string)}`);
          } else if (asset_type === "owned_pixels") {
            if (item.creation_time) lines.push(`- **Created**: ${formatDate(item.creation_time as string)}`);
          }
          lines.push("");
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), label) }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Business Users ──────────────────────────────────────────────────
  server.registerTool(
    "meta_list_business_users",
    {
      title: "List Business Users",
      description: `Lists people and system users who have access to a Business Manager, with their roles.

Args:
  - business_id: Business Manager ID
  - user_type (optional): "people" (default "all"), "system_users", or "all"
  - limit (optional, default 50): Max results per category`,
      inputSchema: z
        .object({
          business_id: z.string().describe("Business Manager ID"),
          user_type: z.enum(["people", "system_users", "all"]).default("all"),
          limit: z.number().int().min(1).max(100).default(50),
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
    async ({ business_id, user_type, limit, response_format }) => {
      try {
        interface BizUser { id: string; name?: string; role?: string; email?: string | null }
        const fetchEdge = (edge: string) =>
          client
            .get<MetaPaginatedResponse<BizUser>>(`/${business_id}/${edge}`, {
              fields: "id,name,role,email",
              limit,
            })
            .then((d) => d.data ?? [])
            .catch(() => [] as BizUser[]);

        const [people, systemUsers] = await Promise.all([
          user_type === "system_users" ? Promise.resolve([] as BizUser[]) : fetchEdge("business_users"),
          user_type === "people" ? Promise.resolve([] as BizUser[]) : fetchEdge("system_users"),
        ]);
        const all = [
          ...people.map((u) => ({ ...u, user_type: "person" as const })),
          ...systemUsers.map((u) => ({ ...u, user_type: "system_user" as const })),
        ];

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(all, null, 2) }] };
        }
        if (!all.length) {
          return { content: [{ type: "text", text: "No users found for this business." }] };
        }
        const lines = [`# Business Users (${all.length})`, ""];
        for (const u of all) {
          lines.push(`- **${u.name ?? u.id}** (\`${u.id}\`) — ${u.user_type === "system_user" ? "System user" : "Person"}, role: ${u.role ?? "?"}${u.email ? `, ${u.email}` : ""}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Create A/B Test (Ad Study) ───────────────────────────────────────────
  server.registerTool(
    "meta_create_ad_study",
    {
      title: "[DEPRECATED — use meta_create_experiment] Create A/B Test (Ad Study)",
      description: `Creates an A/B test (ad study) to compare campaigns or ad sets.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - name (string): Study name
  - description (string, optional): Study description
  - start_time (string): ISO 8601 start time
  - end_time (string): ISO 8601 end time
  - type (enum): SPLIT_TEST or HOLDOUT
  - cells (array): Test cells, each with name, treatment_percentage, and optional campaign_ids/adset_ids
  - confidence_level (number, default 95): Statistical confidence level (e.g., 90, 95, 99)

Returns: The created study ID.`,
      inputSchema: z
        .object({
          ad_account_id: z.string().describe("Ad account ID (e.g., act_123456789)"),
          name: z.string().min(1).describe("Study name"),
          description: z.string().optional().describe("Study description"),
          start_time: z.string().describe("ISO 8601 start time"),
          end_time: z.string().describe("ISO 8601 end time"),
          type: z.enum(["SPLIT_TEST", "HOLDOUT"]).describe("Study type"),
          cells: z
            .array(
              z.object({
                name: z.string().describe("Cell name"),
                treatment_percentage: z.number().min(1).max(100).describe("Traffic percentage for this cell"),
                campaign_ids: z.array(z.string()).optional().describe("Campaign IDs in this cell"),
                adset_ids: z.array(z.string()).optional().describe("Ad set IDs in this cell"),
              })
            )
            .min(2)
            .describe("Test cells (minimum 2)"),
          confidence_level: z.number().default(95).describe("Statistical confidence level"),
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
    async ({ ad_account_id, name, description, start_time, end_time, type, cells, confidence_level, response_format }) => {
      try {
        const payload: Record<string, unknown> = {
          name,
          start_time,
          end_time,
          type,
          cells: cells.map((cell) => {
            const c: Record<string, unknown> = {
              name: cell.name,
              treatment_percentage: cell.treatment_percentage,
            };
            if (cell.campaign_ids?.length) c.campaigns = cell.campaign_ids;
            if (cell.adset_ids?.length) c.adsets = cell.adset_ids;
            return c;
          }),
          confidence_level,
        };
        if (description) payload.description = description;

        const result = await client.post<{ id: string }>(
          `/${ad_account_id}/ad_studies`,
          payload
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        return {
          content: [{
            type: "text",
            text: `A/B test created successfully.\n\n- **Study ID**: \`${result.id}\`\n- **Name**: ${name}\n- **Type**: ${type}\n- **Cells**: ${cells.length}`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List A/B Tests (Ad Studies) ──────────────────────────────────────────
  const adStudiesSchema = z
    .object({
      ad_account_id: z.string().describe("Ad account ID (e.g., act_123456789)"),
      limit: z.number().int().min(1).max(50).default(10),
      response_format: ResponseFormatSchema,
    })
    .strict();

  const listAdStudies = async ({
    ad_account_id,
    limit,
    response_format,
  }: {
    ad_account_id: string;
    limit: number;
    response_format: "markdown" | "json";
  }): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> => {
    try {
      const data = await client.get<MetaPaginatedResponse<Record<string, unknown>>>(
        `/${ad_account_id}/ad_studies`,
        {
          fields: "id,name,description,start_time,end_time,type,results,cells",
          limit,
        }
      );

      if (!data.data?.length) {
        if (response_format === "json") {
          return jsonDataResult(data);
        }
        return { content: [{ type: "text", text: "No A/B tests found for this ad account." }] };
      }

      if (response_format === "json") {
        return jsonDataResult(data);
      }

      const lines = [`# A/B Tests (${data.data.length})`, ""];
      for (const study of data.data) {
        lines.push(`## ${study.name ?? "Unnamed"} (\`${study.id}\`)`);
        if (study.type) lines.push(`- **Type**: ${study.type}`);
        if (study.description) lines.push(`- **Description**: ${truncateField(study.description as string, 200)}`);
        if (study.start_time) lines.push(`- **Start**: ${formatDate(study.start_time as string)}`);
        if (study.end_time) lines.push(`- **End**: ${formatDate(study.end_time as string)}`);
        if (study.cells && Array.isArray(study.cells)) {
          lines.push(`- **Cells**: ${(study.cells as Array<Record<string, unknown>>).length}`);
        }
        if (study.results) lines.push(`- **Results**: ${JSON.stringify(study.results)}`);
        lines.push("");
      }
      return { content: [{ type: "text", text: truncate(lines.join("\n"), "A/B tests") }] };
    } catch (error) {
      return errorResult(error);
    }
  };

  const adStudiesAnnotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  } as const;

  server.registerTool(
    "meta_get_ad_studies",
    {
      title: "[DEPRECATED — use meta_list_experiments] List A/B Tests (Ad Studies)",
      description: `Lists A/B tests (ad studies) for a Meta ad account.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - limit (number): Max results (1–50, default 10)

Returns: List of studies with name, type, status, dates, and results.`,
      inputSchema: adStudiesSchema,
      annotations: adStudiesAnnotations,
    },
    listAdStudies
  );

  server.registerTool(
    "meta_list_ad_studies",
    {
      title: "[DEPRECATED — use meta_list_experiments] List A/B Tests (Ad Studies)",
      description: `Alias for meta_get_ad_studies. Lists A/B tests (ad studies) for a Meta ad account.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - limit (number): Max results (1–50, default 10)`,
      inputSchema: adStudiesSchema,
      annotations: adStudiesAnnotations,
    },
    listAdStudies
  );

  // ─── Get A/B Test Results ─────────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad_study_results",
    {
      title: "[DEPRECATED — use meta_get_experiment] Get A/B Test Results",
      description: `Gets detailed results of a specific A/B test (ad study).

Args:
  - study_id (string): The ad study ID

Returns: Study details including winner, confidence level, and per-cell metrics.`,
      inputSchema: z
        .object({
          study_id: z.string().describe("Ad study ID"),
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
    async ({ study_id, response_format }) => {
      try {
        const data = await client.get<Record<string, unknown>>(
          `/${study_id}`,
          {
            fields: "id,name,type,start_time,end_time,results,cells,confidence_level",
          }
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [
          `# A/B Test Results: ${data.name ?? study_id}`,
          "",
        ];
        if (data.type) lines.push(`- **Type**: ${data.type}`);
        if (data.confidence_level) lines.push(`- **Confidence Level**: ${data.confidence_level}%`);
        if (data.start_time) lines.push(`- **Start**: ${formatDate(data.start_time as string)}`);
        if (data.end_time) lines.push(`- **End**: ${formatDate(data.end_time as string)}`);
        lines.push("");

        if (data.results) {
          lines.push(`## Results`);
          const results = data.results as Record<string, unknown>;
          if (results.winner) lines.push(`- **Winner**: ${JSON.stringify(results.winner)}`);
          lines.push(`- **Raw**: ${JSON.stringify(results)}`);
          lines.push("");
        }

        if (data.cells && Array.isArray(data.cells)) {
          lines.push(`## Cells`);
          for (const cell of data.cells as Array<Record<string, unknown>>) {
            lines.push(`### ${cell.name ?? "Unnamed Cell"}`);
            if (cell.treatment_percentage != null) lines.push(`- **Traffic**: ${cell.treatment_percentage}%`);
            if (cell.campaigns) lines.push(`- **Campaigns**: ${JSON.stringify(cell.campaigns)}`);
            if (cell.adsets) lines.push(`- **Ad Sets**: ${JSON.stringify(cell.adsets)}`);
            lines.push("");
          }
        }

        return { content: [{ type: "text", text: truncate(lines.join("\n"), "A/B test results") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get / Update A/B Test (Ad Study) ────────────────────────────────────
  server.registerTool(
    "meta_get_ad_study",
    {
      title: "[DEPRECATED — use meta_get_experiment] Get A/B Test Details",
      description: `Gets details for a single A/B test (ad study).

Args:
  - study_id (string): Ad study ID`,
      inputSchema: z
        .object({
          study_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ study_id, response_format }) => {
      try {
        const data = await client.get<Record<string, unknown>>(`/${study_id}`, {
          fields: "id,name,description,type,start_time,end_time,results,cells,confidence_level",
        });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        const lines = [`# A/B Test: ${data.name ?? study_id}`, ""];
        if (data.type) lines.push(`- **Type**: ${data.type}`);
        if (data.description) lines.push(`- **Description**: ${data.description}`);
        if (data.start_time) lines.push(`- **Start**: ${formatDate(data.start_time as string)}`);
        if (data.end_time) lines.push(`- **End**: ${formatDate(data.end_time as string)}`);
        if (data.confidence_level) lines.push(`- **Confidence**: ${data.confidence_level}%`);
        if (data.cells) lines.push(`- **Cells**: ${(data.cells as unknown[]).length}`);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_update_ad_study",
    {
      title: "[DEPRECATED — use meta_update_experiment] Update A/B Test",
      description: `Updates an A/B test's name or description.

Args:
  - study_id (string): Ad study ID
  - name (string, optional): New name
  - description (string, optional): New description

At least one field is required.`,
      inputSchema: z
        .object({
          study_id: z.string(),
          name: z.string().min(1).optional(),
          description: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ study_id, name, description, response_format }) => {
      try {
        if (!name && description === undefined) {
          return { content: [{ type: "text", text: "Error: provide name or description." }], isError: true };
        }
        const body: Record<string, unknown> = {};
        if (name) body.name = name;
        if (description !== undefined) body.description = description;
        const result = await client.post<Record<string, unknown>>(`/${study_id}`, body);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `A/B test \`${study_id}\` updated.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Check Experiment Eligibility ─────────────────────────────────────────
  server.registerTool(
    "meta_check_experiment_eligibility",
    {
      title: "Check Experiment Eligibility",
      description: `Checks whether an ad account (or specific published campaigns/ad sets/ads) can run A/B tests (split tests / holdouts).

Evaluates account standing, entity count and status, budgets, and existing running studies, then reports eligibility plus warnings and recommendations. This is a best-effort check against the public Marketing API — Meta may still reject study creation for reasons only visible server-side.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - entity_ids (array, optional): Campaign, ad set, or ad IDs to check (all must be the same type). When omitted, evaluates the account's active campaigns.
  - response_format (string): "text" (default) or "json"`,
      inputSchema: z
        .object({
          ad_account_id: z.string().describe("Ad account ID (e.g., act_123456789)"),
          entity_ids: z
            .array(z.string())
            .max(50)
            .optional()
            .describe("Published campaign/ad set/ad IDs of one type to check; omit to evaluate account campaigns"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, entity_ids, response_format }) => {
      try {
        const num = (v: unknown) => {
          const n = parseFloat(String(v ?? 0));
          return Number.isFinite(n) ? n : 0;
        };

        const [account, campaigns, studies] = await Promise.all([
          client.get<Record<string, unknown>>(`/${ad_account_id}`, {
            fields: "name,account_id,currency,timezone_name,amount_spent,spend_cap,balance",
          }),
          client.get<MetaPaginatedResponse<Record<string, unknown>>>(`/${ad_account_id}/campaigns`, {
            fields: "id,name,objective,status,effective_status,daily_budget,lifetime_budget",
            limit: 100,
          }),
          client.get<MetaPaginatedResponse<Record<string, unknown>>>(`/${ad_account_id}/ad_studies`, {
            fields: "id,name,type,start_time,end_time",
            limit: 50,
          }).catch(() => ({ data: [] }) as MetaPaginatedResponse<Record<string, unknown>>),
        ]);

        const allCampaigns = campaigns.data ?? [];
        const activeCampaigns = allCampaigns.filter((c) =>
          ["ACTIVE"].includes(String(c.effective_status))
        );
        const now = new Date();
        const runningStudies = (studies.data ?? []).filter((s) => {
          const end = s.end_time ? new Date(String(s.end_time)) : null;
          return !end || end > now;
        });

        // Resolve entities to check: explicit IDs or active campaigns
        interface EntityCheck {
          id: string;
          name: string;
          status: string;
          has_budget: boolean;
          objective?: string;
        }
        const entities: EntityCheck[] = [];
        const entityErrors: string[] = [];

        if (entity_ids?.length) {
          for (const id of entity_ids) {
            try {
              const e = await client.get<Record<string, unknown>>(`/${id}`, {
                fields: "id,name,status,effective_status,daily_budget,lifetime_budget",
              });
              let objective: string | undefined;
              try {
                const withObj = await client.get<Record<string, unknown>>(`/${id}`, { fields: "objective" });
                objective = withObj.objective ? String(withObj.objective) : undefined;
              } catch {
                /* ads/ad sets have no objective field */
              }
              entities.push({
                id,
                name: String(e.name ?? id),
                status: String(e.effective_status ?? e.status ?? "unknown"),
                has_budget: num(e.daily_budget) > 0 || num(e.lifetime_budget) > 0,
                objective,
              });
            } catch (err) {
              entityErrors.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
        } else {
          for (const c of activeCampaigns.slice(0, 50)) {
            entities.push({
              id: String(c.id),
              name: String(c.name ?? c.id),
              status: String(c.effective_status),
              has_budget: num(c.daily_budget) > 0 || num(c.lifetime_budget) > 0,
              objective: c.objective ? String(c.objective) : undefined,
            });
          }
        }

        // Eligibility assessment
        const warnings: string[] = [];
        const blockers: string[] = [];
        const eligibleEntities = entities.filter((e) => e.status === "ACTIVE");

        if (!entities.length) {
          blockers.push("No eligible entities found — need at least 2 active campaigns/ad sets/ads to compare.");
        } else if (entities.length < 2) {
          blockers.push(`Only ${entities.length} entit${entities.length === 1 ? "y" : "ies"} to check — an A/B test needs at least 2.`);
        }
        if (eligibleEntities.length < 2 && entities.length >= 2) {
          warnings.push(`Only ${eligibleEntities.length} of ${entities.length} entities are ACTIVE — paused entities can't serve in a test.`);
        }
        const noBudget = entities.filter((e) => e.status === "ACTIVE" && !e.has_budget);
        if (noBudget.length) {
          warnings.push(`${noBudget.length} active ${noBudget.length === 1 ? "entity has" : "entities have"} no campaign-level budget — budget may live on ad sets (fine for campaign tests) or delivery may stall.`);
        }
        const archived = entities.filter((e) => ["ARCHIVED", "DELETED"].includes(e.status));
        if (archived.length) {
          blockers.push(`${archived.length} ${archived.length === 1 ? "entity is" : "entities are"} ARCHIVED/DELETED and can't be used.`);
        }
        if (runningStudies.length) {
          warnings.push(`${runningStudies.length} stud${runningStudies.length === 1 ? "y is" : "ies are"} already scheduled/running (${runningStudies.map((s) => s.name ?? s.id).join(", ")}) — overlapping tests on the same entities may conflict.`);
        }
        if (num(account.amount_spent) === 0) {
          warnings.push("Account shows zero lifetime spend — brand-new accounts may face additional review or minimum-volume requirements Meta doesn't document publicly.");
        }
        entityErrors.forEach((e) => warnings.push(`Could not load entity: ${e}`));

        const splitTestEligible = blockers.length === 0 && eligibleEntities.length >= 2;
        const holdoutEligible = blockers.length === 0 && eligibleEntities.length >= 1 && activeCampaigns.length >= 1;

        const result = {
          ad_account: { id: ad_account_id, name: account.name, currency: account.currency },
          entities_checked: entities.length,
          active_entities: eligibleEntities.length,
          running_studies: runningStudies.length,
          eligibility: {
            split_test: splitTestEligible ? "likely_eligible" : "not_eligible",
            holdout: holdoutEligible ? "likely_eligible" : "not_eligible",
            lift_study: "not_assessable_via_api — check Ads Manager → Experiments",
          },
          blockers,
          warnings,
          entities: entities.map((e) => ({
            id: e.id,
            name: e.name,
            status: e.status,
            objective: e.objective,
            has_budget: e.has_budget,
          })),
          note: "Best-effort check via Marketing API. Final eligibility is decided by Meta at study creation.",
        };

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        const lines = [
          `# Experiment Eligibility — ${account.name ?? ad_account_id}`,
          `**Entities checked**: ${entities.length} (${eligibleEntities.length} active) | **Running studies**: ${runningStudies.length}`,
          "",
          `- **A/B test (split test)**: ${splitTestEligible ? "✅ likely eligible" : "❌ not eligible"}`,
          `- **Holdout**: ${holdoutEligible ? "✅ likely eligible" : "❌ not eligible"}`,
          `- **Lift study**: ⚠️ not assessable via API — check Ads Manager → Experiments`,
          "",
        ];
        if (blockers.length) {
          lines.push("## Blockers");
          blockers.forEach((b) => lines.push(`- ⛔ ${b}`));
          lines.push("");
        }
        if (warnings.length) {
          lines.push("## Warnings");
          warnings.forEach((w) => lines.push(`- ⚠️ ${w}`));
          lines.push("");
        }
        lines.push("## Entities");
        for (const e of entities.slice(0, 20)) {
          lines.push(`- \`${e.id}\` ${e.name} — ${e.status}${e.objective ? ` (${e.objective})` : ""}`);
        }
        if (entities.length > 20) lines.push(`- …and ${entities.length - 20} more`);
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "experiment eligibility") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Lead Gen Forms ──────────────────────────────────────────────
  server.registerTool(
    "meta_list_leadgen_forms",
    {
      title: "List Lead Gen Forms",
      description: `Lists lead generation forms for a Facebook Page.

Lead forms are used with OUTCOME_LEADS campaigns to collect user information.

Requires: meta_list_pages must be called first to load page tokens.

Args:
  - page_id (string): Facebook Page ID
  - limit (number): Max results (1–100, default 20)

Returns form IDs, names, status, and creation times.`,
      inputSchema: z
        .object({
          page_id: z.string().describe("Facebook Page ID"),
          limit: z.number().int().min(1).max(100).default(20),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ page_id, limit, after, response_format }) => {
      try {
        const pageToken = client.requirePageToken(page_id);
        const params: Record<string, unknown> = {
          fields: "id,name,status,created_time,leads_count,locale,questions",
          limit,
        };
        if (after) params.after = after;

        const data = await client.getWithToken<MetaPaginatedResponse<{
          id: string;
          name: string;
          status: string;
          created_time?: string;
          leads_count?: number;
          locale?: string;
          questions?: Array<{ key: string; label: string; type: string }>;
        }>>(`/${page_id}/leadgen_forms`, pageToken, params);

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No lead gen forms found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const nextCursor = data.paging?.cursors?.after;
        const lines = [`# Lead Gen Forms (${data.data.length})`, ""];
        for (const form of data.data) {
          lines.push(`## ${form.name} (\`${form.id}\`)`);
          lines.push(`- **Status**: ${form.status}`);
          if (form.leads_count !== undefined) lines.push(`- **Leads**: ${formatNumber(form.leads_count)}`);
          if (form.locale) lines.push(`- **Locale**: ${form.locale}`);
          if (form.created_time) lines.push(`- **Created**: ${formatDate(form.created_time)}`);
          if (form.questions?.length) {
            lines.push(`- **Questions**: ${form.questions.map(q => q.label || q.key).join(", ")}`);
          }
          lines.push("");
        }
        if (nextCursor) lines.push(buildPaginationNote(data.data.length, nextCursor));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "lead gen forms") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Lead Gen Form Leads ────────────────────────────────────────────
  server.registerTool(
    "meta_get_leadgen_leads",
    {
      title: "Get Leads from Form",
      description: `Gets submitted leads from a lead generation form.

Requires: meta_list_pages must be called first to load page tokens.

Args:
  - form_id (string): Lead gen form ID (from meta_list_leadgen_forms)
  - page_id (string): Page ID (for authentication)
  - limit (number): Max results (1–100, default 25)
  - after (string, optional): Pagination cursor

Returns lead data including field values, creation time, and ad info.`,
      inputSchema: z
        .object({
          form_id: z.string().describe("Lead gen form ID"),
          page_id: z.string().describe("Page ID (for token)"),
          limit: z.number().int().min(1).max(100).default(25),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ form_id, page_id, limit, after, response_format }) => {
      try {
        const pageToken = client.requirePageToken(page_id);
        const params: Record<string, unknown> = {
          fields: "id,created_time,field_data,ad_id,ad_name,campaign_id,campaign_name,adset_id,adset_name",
          limit,
        };
        if (after) params.after = after;

        const data = await client.getWithToken<MetaPaginatedResponse<{
          id: string;
          created_time: string;
          field_data: Array<{ name: string; values: string[] }>;
          ad_id?: string;
          ad_name?: string;
          campaign_id?: string;
          campaign_name?: string;
          adset_id?: string;
          adset_name?: string;
        }>>(`/${form_id}/leads`, pageToken, params);

        if (!data.data?.length) {
          if (response_format === "json") {
            return jsonDataResult(data);
          }
          return { content: [{ type: "text", text: "No leads found." }] };
        }

        if (response_format === "json") {
          return jsonDataResult(data);
        }

        const nextCursor = data.paging?.cursors?.after;
        const lines = [`# Leads (${data.data.length})`, ""];
        for (const lead of data.data) {
          lines.push(`## Lead \`${lead.id}\` (${formatDate(lead.created_time)})`);
          for (const field of lead.field_data) {
            lines.push(`- **${field.name}**: ${field.values.join(", ")}`);
          }
          if (lead.campaign_name) lines.push(`- _Campaign: ${lead.campaign_name}_`);
          if (lead.ad_name) lines.push(`- _Ad: ${lead.ad_name}_`);
          lines.push("");
        }
        if (nextCursor) lines.push(buildPaginationNote(data.data.length, nextCursor));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "leads") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Ad Rule ─────────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad_rule",
    {
      title: "Get Ad Rule Details",
      description: `Gets details for a specific automated ad rule.

Args:
  - rule_id (string): Ad rule ID`,
      inputSchema: z
        .object({
          rule_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ rule_id, response_format }) => {
      try {
        const data = await client.get<{
          id: string;
          name: string;
          status: string;
          evaluation_spec?: Record<string, unknown>;
          execution_spec?: Record<string, unknown>;
          schedule_spec?: Record<string, unknown>;
          created_time?: string;
          updated_time?: string;
        }>(`/${rule_id}`, {
          fields: "id,name,status,evaluation_spec,execution_spec,schedule_spec,created_time,updated_time",
        });

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [
          `# Rule: ${data.name}`,
          "",
          `- **ID**: \`${data.id}\``,
          `- **Status**: ${data.status}`,
          data.evaluation_spec ? `- **Evaluation**: ${JSON.stringify(data.evaluation_spec, null, 2)}` : "",
          data.execution_spec ? `- **Action**: ${JSON.stringify(data.execution_spec, null, 2)}` : "",
          data.schedule_spec ? `- **Schedule**: ${JSON.stringify(data.schedule_spec, null, 2)}` : "",
          data.created_time ? `- **Created**: ${formatDate(data.created_time)}` : "",
          data.updated_time ? `- **Updated**: ${formatDate(data.updated_time)}` : "",
        ].filter(Boolean);

        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Minimum Budgets ──────────────────────────────────────────────
  server.registerTool(
    "meta_get_minimum_budgets",
    {
      title: "Get Minimum Ad Budgets",
      description: `Gets the minimum daily and lifetime budgets for an ad account by currency and bid strategy.

Essential to check before creating ad sets — using a budget below the minimum causes API errors.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)

Returns: Minimum budget requirements per bid strategy.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, response_format }) => {
      try {
        const data = await client.get<{ data: Array<{
          currency: string;
          min_daily_budget_imp: number;
          min_daily_budget_low_freq: number;
          min_daily_budget_high_freq: number;
        }> }>(`/${ad_account_id}/minimum_budgets`, {});

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No minimum budget data available." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Minimum Budgets for \`${ad_account_id}\``, ""];
        for (const row of data.data) {
          lines.push(`## ${row.currency}`);
          lines.push(`- **Impressions**: ${formatNumber(row.min_daily_budget_imp)} cents/day`);
          lines.push(`- **Low Frequency Events**: ${formatNumber(row.min_daily_budget_low_freq)} cents/day`);
          lines.push(`- **High Frequency Events**: ${formatNumber(row.min_daily_budget_high_freq)} cents/day`);
          lines.push("");
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── List Offline Event Sets ──────────────────────────────────────────
  server.registerTool(
    "meta_list_offline_event_sets",
    {
      title: "List Offline Event Sets",
      description: `Lists custom conversions for offline conversion management on an ad account.

Meta's legacy offline conversion data set ad-account edge was discontinued with the Offline Conversions API (May 2025). This tool now reads the supported customconversions edge, which returns CustomConversion nodes that can reference offline event sets or other event sources (datasets/pixels).

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - limit (number): Max results (1–100, default 25)
  - after (string, optional): Pagination cursor

Returns: Custom conversion IDs, names, event source details, and configuration.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          limit: z.number().int().min(1).max(100).default(25),
          after: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ ad_account_id, limit, after, response_format }) => {
      try {
        const params: Record<string, unknown> = {
          fields: "id,name,pixel,custom_event_type,rule,creation_time,event_source_id,action_source_type",
          limit,
        };
        if (after) params.after = after;

        const data = await client.get<MetaPaginatedResponse<{
          id: string;
          name: string;
          pixel?: { id: string };
          custom_event_type?: string;
          rule?: string;
          creation_time?: string;
          event_source_id?: string;
          action_source_type?: string;
        }>>(`/${ad_account_id}/customconversions`, params);

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No offline custom conversions found." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }

        const lines = [`# Offline Custom Conversions (${data.data.length})`, ""];
        for (const es of data.data) {
          lines.push(`## ${es.name} (\`${es.id}\`)`);
          if (es.custom_event_type) lines.push(`- **Event type**: ${es.custom_event_type}`);
          if (es.action_source_type) lines.push(`- **Action source**: ${es.action_source_type}`);
          if (es.event_source_id) lines.push(`- **Event source**: \`${es.event_source_id}\``);
          if (es.pixel?.id) lines.push(`- **Pixel**: \`${es.pixel.id}\``);
          if (es.creation_time) lines.push(`- **Created**: ${formatDate(es.creation_time)}`);
          lines.push("");
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Send Offline Conversion Event ───────────────────────────────────
  server.registerTool(
    "meta_send_offline_event",
    {
      title: "Send Offline Conversion Event",
      description: `Sends an offline conversion event via the Conversions API (CAPI).

The legacy Offline Conversions API was discontinued in May 2025. Offline events (in-store purchases, phone orders, etc.) are now sent to a dataset — a pixel/dataset ID — with action_source "physical_store". See meta_send_conversion_event for the general CAPI tool; this tool is a convenience wrapper for offline action sources.

Args:
  - dataset_id (string): Dataset (pixel) ID that receives the event
  - event_name (string): Event name (e.g., "Purchase", "Lead")
  - event_time (number): Unix timestamp of the conversion
  - user_data (object): Customer match data using CAPI keys — em (hashed email), ph (hashed phone), fn, ln, ct, st, zp, country, external_id, etc. All PII must be SHA256 hashed.
  - custom_data (object, optional): { currency, value, content_name, order_id }
  - action_source (string, optional): Defaults to "physical_store". Other offline-friendly values: "phone_call", "chat", "email", "other".
  - event_id (string, optional): Deduplication ID

Returns: Number of events received.`,
      inputSchema: z
        .object({
          dataset_id: z.string().describe("Dataset (pixel) ID that receives the event"),
          event_name: z.string().describe("Event name (e.g., 'Purchase')"),
          event_time: z.number().describe("Unix timestamp"),
          user_data: z.record(z.string(), z.string()).describe("Customer match data — CAPI user_data keys (hashed PII)"),
          custom_data: z.object({
            currency: z.string().optional(),
            value: z.number().optional(),
            content_name: z.string().optional(),
            order_id: z.string().optional(),
          }).optional(),
          action_source: z.enum(["physical_store", "phone_call", "chat", "email", "other"]).default("physical_store").describe("Where the offline conversion originated"),
          event_id: z.string().optional().describe("Deduplication ID"),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ dataset_id, event_name, event_time, user_data, custom_data, action_source, event_id, response_format }) => {
      try {
        const event: Record<string, unknown> = {
          event_name,
          event_time,
          action_source,
          user_data,
        };
        if (custom_data) event.custom_data = custom_data;
        if (event_id) event.event_id = event_id;

        const result = await client.post<{ events_received: number; messages?: string[]; fbtrace_id?: string }>(
          `/${dataset_id}/events`,
          { data: [event] }
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        const lines = [
          `# Offline Event Sent`,
          "",
          `- **Events Received**: ${result.events_received}`,
          `- **Event Name**: ${event_name}`,
          `- **Dataset**: \`${dataset_id}\``,
          `- **Action Source**: ${action_source}`,
        ];
        if (result.fbtrace_id) lines.push(`- **Trace ID**: ${result.fbtrace_id}`);
        if (result.messages?.length) lines.push("", "**Messages**:", ...result.messages.map((m) => `- ${m}`));
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Update Ad Creative ──────────────────────────────────────────────────
  server.registerTool(
    "meta_update_ad_creative",
    {
      title: "Update Ad Creative",
      description: `Updates metadata on an existing ad creative. Cannot edit the creative's visible content.

Args:
  - creative_id (string): Creative ID
  - name (string, optional): New creative name
  - status (string, optional): ACTIVE, PAUSED, ARCHIVED, or DELETED
  - adlabels (array, optional): Label specs, each {"id":"..."} or {"name":"..."} — replaces all existing labels

At least one of name, status, or adlabels is required.`,
      inputSchema: z
        .object({
          creative_id: z.string(),
          name: z.string().min(1).optional(),
          status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED", "DELETED"]).optional(),
          adlabels: z
            .array(z.object({ id: z.string().optional(), name: z.string().optional() }).strict())
            .optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ creative_id, name, status, adlabels, response_format }) => {
      try {
        if (!name && !status && !adlabels) {
          return { content: [{ type: "text", text: "Error: provide at least one of name, status, or adlabels." }], isError: true };
        }
        const fields: Record<string, unknown> = {};
        if (name) fields.name = name;
        if (status) fields.status = status;
        if (adlabels) fields.adlabels = adlabels;

        await client.post(`/${creative_id}`, fields);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify({ success: true, id: creative_id }, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Ad creative \`${creative_id}\` updated.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Delete Ad Creative ──────────────────────────────────────────────────
  server.registerTool(
    "meta_delete_ad_creative",
    {
      title: "Delete Ad Creative",
      description: `Deletes an ad creative. Fails if any non-archived/non-deleted ad still uses it — archive or delete those ads first (meta_update_ad status=ARCHIVED).

Args:
  - creative_id (string): Creative ID to delete`,
      inputSchema: z
        .object({ creative_id: z.string() })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ creative_id }) => {
      try {
        // No pre-flight usage check: the `/{creative_id}/ads` edge was removed
        // from the Graph API. The DELETE itself fails server-side when the
        // creative is still referenced by live ads, which surfaces the error.
        const result = await client.delete<{ success: boolean }>(`/${creative_id}`);
        return {
          content: [{
            type: "text",
            text: result.success ? `Ad creative \`${creative_id}\` deleted.` : `Failed to delete creative \`${creative_id}\`.`,
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Boost Instagram Post ────────────────────────────────────────────────
  server.registerTool(
    "meta_boost_instagram_post",
    {
      title: "Boost Instagram Post",
      description: `Creates a paused ad campaign promoting an existing Instagram media (photo, video, reel, carousel) as a boost. Creates campaign → ad set → ad with a creative built from source_instagram_media_id. Everything stays PAUSED — activate later with meta_update_campaign/meta_update_adset/meta_update_ad status=ACTIVE.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456)
  - ig_media_id (string): Instagram media ID to boost (from meta_get_instagram_media / media list)
  - instagram_account_id (string, optional): IG professional account ID; resolved from the media owner when omitted
  - page_id (string, optional): Facebook Page ID for the ad identity; resolved via the ad account's promote_pages when omitted
  - daily_budget (number, optional): Daily budget in cents (default 500)
  - duration_days (number, optional): Days to run, 1–365 (default 6)
  - objective (string, optional): OUTCOME_ENGAGEMENT (default), OUTCOME_AWARENESS, OUTCOME_TRAFFIC, OUTCOME_LEADS, OUTCOME_SALES
  - targeting (string, optional): JSON targeting spec; defaults to Advantage+ audience
  - promoted_object (string, optional): JSON promoted_object for non-engagement objectives (e.g. {"page_id":"..."})
  - call_to_action (string, optional): JSON call_to_action for the creative, e.g. {"type":"LEARN_MORE","value":{"link":"https://..."}}
  - campaign_name / adset_name / ad_name (string, optional): Override generated names
  - dsa_beneficiary / dsa_payor (string, optional): EU DSA fields passed to the ad set when provided`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          ig_media_id: z.string(),
          instagram_account_id: z.string().optional(),
          page_id: z.string().optional(),
          daily_budget: z.number().int().positive().default(500),
          duration_days: z.number().int().min(1).max(365).default(6),
          objective: z.enum(["OUTCOME_ENGAGEMENT", "OUTCOME_AWARENESS", "OUTCOME_TRAFFIC", "OUTCOME_LEADS", "OUTCOME_SALES"]).default("OUTCOME_ENGAGEMENT"),
          targeting: z.string().optional().describe("JSON targeting spec"),
          promoted_object: z.string().optional().describe("JSON promoted_object"),
          call_to_action: z.string().optional().describe("JSON call_to_action"),
          campaign_name: z.string().optional(),
          adset_name: z.string().optional(),
          ad_name: z.string().optional(),
          dsa_beneficiary: z.string().optional(),
          dsa_payor: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, ig_media_id, instagram_account_id, page_id, daily_budget, duration_days, objective, targeting, promoted_object, call_to_action, campaign_name, adset_name, ad_name, dsa_beneficiary, dsa_payor, response_format }) => {
      try {
        let igUserId = instagram_account_id;
        let mediaLabel = ig_media_id;
        if (!igUserId) {
          const media = await client.get<{ owner?: { id?: string }; username?: string }>(`/${ig_media_id}`, {
            fields: "owner,username",
          });
          igUserId = media.owner?.id;
          if (media.username) mediaLabel = `@${media.username} ${ig_media_id}`;
          if (!igUserId) {
            return {
              content: [{ type: "text", text: `Could not resolve the Instagram account that owns media \`${ig_media_id}\`. Pass instagram_account_id explicitly.` }],
              isError: true,
            };
          }
        }

        let resolvedPageId = page_id;
        if (!resolvedPageId) {
          const pages = await client.get<MetaPaginatedResponse<{ id: string; name?: string; instagram_business_account?: { id?: string } }>>(
            `/${ad_account_id}/promote_pages`,
            { fields: "id,name,instagram_business_account", limit: 100 }
          );
          const match = (pages.data ?? []).find((p) => p.instagram_business_account?.id === igUserId);
          resolvedPageId = match?.id;
          if (!resolvedPageId) {
            return {
              content: [{ type: "text", text: `Could not find a promotable Facebook Page linked to IG account \`${igUserId}\` on ad account \`${ad_account_id}\`. Pass page_id explicitly (see meta_list_pages).` }],
              isError: true,
            };
          }
        }

        const creativeFields: Record<string, unknown> = {
          name: `Boost ${mediaLabel}`,
          object_id: resolvedPageId,
          source_instagram_media_id: ig_media_id,
          instagram_user_id: igUserId,
        };
        if (call_to_action) creativeFields.call_to_action = JSON.parse(call_to_action);
        const creative = await client.post<{ id: string }>(`/${ad_account_id}/adcreatives`, creativeFields);

        const campaign = await client.post<{ id: string }>(`/${ad_account_id}/campaigns`, {
          name: campaign_name ?? `Boost: ${mediaLabel}`,
          objective,
          status: "PAUSED",
          special_ad_categories: [],
        });

        const now = new Date();
        const end = new Date(now.getTime() + duration_days * 86400000);
        const adsetFields: Record<string, unknown> = {
          name: adset_name ?? `Boost ad set ${mediaLabel}`,
          campaign_id: campaign.id,
          daily_budget,
          billing_event: "IMPRESSIONS",
          optimization_goal: "REACH",
          targeting: targeting ? JSON.parse(targeting) : { targeting_automation: { advantage_audience: 1 } },
          start_time: now.toISOString(),
          end_time: end.toISOString(),
          status: "PAUSED",
        };
        if (promoted_object) adsetFields.promoted_object = JSON.parse(promoted_object);
        if (dsa_beneficiary) adsetFields.dsa_beneficiary = dsa_beneficiary;
        if (dsa_payor) adsetFields.dsa_payor = dsa_payor;
        const adset = await client.post<{ id: string }>(`/${ad_account_id}/adsets`, adsetFields);

        const ad = await client.post<{ id: string }>(`/${ad_account_id}/ads`, {
          name: ad_name ?? `Boost ad ${mediaLabel}`,
          adset_id: adset.id,
          creative: { creative_id: creative.id },
          status: "PAUSED",
        });

        const result = {
          campaign_id: campaign.id,
          adset_id: adset.id,
          ad_id: ad.id,
          creative_id: creative.id,
          page_id: resolvedPageId,
          instagram_account_id: igUserId,
          status: "PAUSED",
        };
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return {
          content: [{
            type: "text",
            text: [
              `# Instagram Boost Created (all PAUSED)`,
              "",
              `- **Campaign**: \`${campaign.id}\``,
              `- **Ad Set**: \`${adset.id}\``,
              `- **Ad**: \`${ad.id}\``,
              `- **Creative**: \`${creative.id}\``,
              `- **Page**: \`${resolvedPageId}\` | **IG account**: \`${igUserId}\``,
              `- **Budget**: ${daily_budget} cents/day for ${duration_days} day(s)`,
              "",
              "Activate when ready: meta_update_campaign + meta_update_adset + meta_update_ad with status=ACTIVE.",
            ].join("\n"),
          }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Get Ad Errors ───────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad_errors",
    {
      title: "Get Ad Errors",
      description: `Fetches delivery-blocking issues_info for campaigns, ad sets, or ads. Only hard-stop problems are returned — not performance or pacing notes.

Args:
  - entity_ids (string[]): Campaign, ad set, or ad IDs (numeric, 1–25)
  - ad_account_id (string, optional): If given, fetches errors for all child ads/ad sets under it instead`,
      inputSchema: z
        .object({
          entity_ids: z.array(z.string()).min(1).max(25).optional(),
          ad_account_id: z.string().optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ entity_ids, ad_account_id, response_format }) => {
      try {
        type IssueInfo = { error_code?: number; error_summary?: string; error_message?: string; error_type?: string; error_user_title?: string; error_user_msg?: string };
        type EntityWithIssues = { id: string; name?: string; effective_status?: string; issues_info?: IssueInfo[] };

        let entities: EntityWithIssues[] = [];
        if (ad_account_id) {
          const [ads, adsets] = await Promise.all([
            client.get<MetaPaginatedResponse<EntityWithIssues>>(`/${ad_account_id}/ads`, { fields: "id,name,effective_status,issues_info", limit: 100 }),
            client.get<MetaPaginatedResponse<EntityWithIssues>>(`/${ad_account_id}/adsets`, { fields: "id,name,effective_status,issues_info", limit: 100 }),
          ]);
          entities = [...(ads.data ?? []), ...(adsets.data ?? [])];
        } else if (entity_ids?.length) {
          entities = await Promise.all(
            entity_ids.map((id) => client.get<EntityWithIssues>(`/${id}`, { fields: "id,name,effective_status,issues_info" }))
          );
        } else {
          return { content: [{ type: "text", text: "Error: provide entity_ids or ad_account_id." }], isError: true };
        }

        const withIssues = entities.filter((e) => e.issues_info?.length);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify({ checked: entities.length, with_issues: withIssues.length, entities: withIssues }, null, 2) }] };
        }
        if (!withIssues.length) {
          return { content: [{ type: "text", text: `Checked ${entities.length} entities — no delivery-blocking issues.` }] };
        }
        const lines = [`# Ad Errors (${withIssues.length} of ${entities.length} entities)`, ""];
        for (const e of withIssues) {
          lines.push(`## \`${e.id}\` — ${e.name ?? "unnamed"} (${e.effective_status ?? "?"})`);
          for (const issue of e.issues_info ?? []) {
            lines.push(`- **${issue.error_user_title ?? issue.error_type ?? "Error"}** (code ${issue.error_code ?? "?"}): ${issue.error_user_msg ?? issue.error_summary ?? issue.error_message ?? ""}`);
          }
          lines.push("");
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "ad errors") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Budget Schedules (dayparting) ────────────────────────────────────────
  const BUDGET_SCHEDULE_FIELDS = "id,budget_value,budget_value_type,time_start,time_end,recurrence_type,status";

  server.registerTool(
    "meta_list_budget_schedules",
    {
      title: "List Budget Schedules",
      description: `Lists budget schedules (dayparting rules) on a campaign. Schedules temporarily override the campaign budget during a time window — e.g. raise spend at peak hours.

Args:
  - campaign_id (string): Campaign ID`,
      inputSchema: z
        .object({
          campaign_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ campaign_id, response_format }) => {
      try {
        const data = await client.get<MetaPaginatedResponse<Record<string, unknown>>>(
          `/${campaign_id}/budget_schedules`,
          { fields: BUDGET_SCHEDULE_FIELDS }
        );
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        if (!data.data?.length) {
          return { content: [{ type: "text", text: `No budget schedules on campaign \`${campaign_id}\`.` }] };
        }
        const lines = [`# Budget Schedules (${data.data.length})`, ""];
        for (const s of data.data) {
          const start = s.time_start ? formatDate(String(s.time_start)) : "?";
          const end = s.time_end ? formatDate(String(s.time_end)) : "?";
          lines.push(`- \`${s.id}\` — ${start} → ${end}: ${s.budget_value} (${s.budget_value_type}), ${s.recurrence_type ?? "?"}, ${s.status ?? "?"}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_create_budget_schedule",
    {
      title: "Create Budget Schedule",
      description: `Creates a budget schedule (daypart) on a campaign, temporarily overriding its budget during a time window.

Args:
  - campaign_id (string): Campaign ID
  - time_start (number): Window start, Unix timestamp in seconds
  - time_end (number): Window end, Unix timestamp in seconds (must be after time_start)
  - budget_value (number): ABSOLUTE → amount in cents (e.g. 5000 = $50.00); MULTIPLIER → factor × 100 (e.g. 150 = 1.5×)
  - budget_value_type (string): "ABSOLUTE" or "MULTIPLIER"`,
      inputSchema: z
        .object({
          campaign_id: z.string(),
          time_start: z.number().int().describe("Window start, Unix seconds"),
          time_end: z.number().int().describe("Window end, Unix seconds"),
          budget_value: z.number().int(),
          budget_value_type: z.enum(["ABSOLUTE", "MULTIPLIER"]),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ campaign_id, time_start, time_end, budget_value, budget_value_type, response_format }) => {
      try {
        if (time_end <= time_start) {
          return { content: [{ type: "text", text: "Error: time_end must be after time_start." }], isError: true };
        }
        const result = await client.post<Record<string, unknown>>(`/${campaign_id}/budget_schedules`, {
          time_start,
          time_end,
          budget_value,
          budget_value_type,
        });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `Budget schedule \`${result.id ?? "?"}\` created on campaign \`${campaign_id}\`.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_delete_budget_schedule",
    {
      title: "Delete Budget Schedule",
      description: `Deletes a campaign budget schedule.

Args:
  - budget_schedule_id (string): Budget schedule ID`,
      inputSchema: z
        .object({
          budget_schedule_id: z.string(),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ budget_schedule_id }) => {
      try {
        const result = await client.delete<{ success: boolean }>(`/${budget_schedule_id}`);
        return {
          content: [
            {
              type: "text",
              text: result.success
                ? `Budget schedule \`${budget_schedule_id}\` deleted.`
                : `Failed to delete budget schedule \`${budget_schedule_id}\`.`,
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
