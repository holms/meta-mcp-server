import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MetaApiClient } from "../services/api.js";
import { errorResult, truncate, truncateField, formatNumber, ResponseFormatSchema } from "../services/utils.js";
import { INSIGHT_FIELDS } from "../constants.js";
import { InsightData, MetaPaginatedResponse } from "../types.js";

const DatePresetSchema = z
  .enum([
    "today",
    "yesterday",
    "this_week_sun_today",
    "this_week_mon_today",
    "last_week_sun_sat",
    "last_week_mon_sun",
    "last_7d",
    "last_14d",
    "last_28d",
    "last_30d",
    "last_90d",
    "this_month",
    "last_month",
    "this_quarter",
    "last_3d",
  ])
  .default("last_30d")
  .describe("Date range preset");

const BreakdownSchema = z
  .array(
    z.enum([
      "age",
      "gender",
      "country",
      "region",
      "device_platform",
      "publisher_platform",
      "platform_position",
      "impression_device",
    ])
  )
  .optional()
  .describe("Breakdown dimensions for segmented data");

function formatInsightsMarkdown(
  data: InsightData[],
  level: string,
  datePreset: string,
  breakdown?: string[]
): string {
  const lines = [
    `# ${level} Insights`,
    `**Period**: ${datePreset}`,
    breakdown?.length ? `**Breakdown**: ${breakdown.join(", ")}` : "",
    "",
  ].filter(Boolean);

  for (const row of data) {
    const label = [
      row.campaign_name ?? row.adset_name ?? row.ad_name ?? row.account_name ?? "",
      row.campaign_id ?? row.adset_id ?? row.ad_id ?? row.account_id ?? "",
    ]
      .filter(Boolean)
      .join(" — ");

    if (label) lines.push(`## ${label}`);
    lines.push(`- **Period**: ${row.date_start} → ${row.date_stop}`);
    // Performance
    if (row.impressions) lines.push(`- **Impressions**: ${formatNumber(row.impressions)}`);
    if (row.reach) lines.push(`- **Reach**: ${formatNumber(row.reach)}`);
    if (row.clicks) lines.push(`- **Clicks**: ${formatNumber(row.clicks)}`);
    if (row.unique_clicks) lines.push(`- **Unique Clicks**: ${formatNumber(row.unique_clicks)}`);
    if (row.frequency) lines.push(`- **Frequency**: ${parseFloat(row.frequency).toFixed(2)}`);
    // Cost metrics — Insights API returns spend/cpm/cpc as dollar strings (not cents)
    if (row.spend) lines.push(`- **Spend**: $${parseFloat(row.spend).toFixed(2)}`);
    if (row.cpm) lines.push(`- **CPM**: $${parseFloat(row.cpm).toFixed(2)}`);
    if (row.cpc) lines.push(`- **CPC**: $${parseFloat(row.cpc).toFixed(2)}`);
    if (row.cpp) lines.push(`- **CPP**: $${parseFloat(row.cpp).toFixed(2)}`);
    // CTR is returned as a percentage (e.g., "2.5" = 2.5%)
    if (row.ctr) lines.push(`- **CTR**: ${parseFloat(row.ctr).toFixed(2)}%`);
    // Engagement
    if (row.inline_link_clicks) lines.push(`- **Link Clicks**: ${formatNumber(row.inline_link_clicks)}`);
    if (row.inline_link_click_ctr) lines.push(`- **Link CTR**: ${parseFloat(row.inline_link_click_ctr).toFixed(2)}%`);
    if (row.outbound_clicks) lines.push(`- **Outbound Clicks**: ${formatNumber(row.outbound_clicks)}`);
    if (row.inline_post_engagement) lines.push(`- **Post Engagement**: ${formatNumber(row.inline_post_engagement)}`);
    if (row.social_spend) lines.push(`- **Social Spend**: $${parseFloat(row.social_spend).toFixed(2)}`);
    // Conversions
    if (row.purchase_roas?.length) {
      for (const r of row.purchase_roas) {
        lines.push(`- **ROAS** (${r.action_type}): ${parseFloat(r.value).toFixed(2)}x`);
      }
    }
    // Quality rankings
    if (row.quality_ranking) lines.push(`- **Quality Ranking**: ${row.quality_ranking}`);
    if (row.engagement_rate_ranking) lines.push(`- **Engagement Rate Ranking**: ${row.engagement_rate_ranking}`);
    if (row.conversion_rate_ranking) lines.push(`- **Conversion Rate Ranking**: ${row.conversion_rate_ranking}`);
    // Video
    if (row.video_thruplay_watched_actions?.length) {
      lines.push(`- **ThruPlays**: ${formatNumber(row.video_thruplay_watched_actions[0].value)}`);
    }
    if (row.video_avg_time_watched_actions?.length) {
      lines.push(`- **Avg Watch Time**: ${row.video_avg_time_watched_actions[0].value}s`);
    }
    if (row.video_p25_watched_actions?.length) lines.push(`- **Video 25%**: ${formatNumber(row.video_p25_watched_actions[0].value)}`);
    if (row.video_p50_watched_actions?.length) lines.push(`- **Video 50%**: ${formatNumber(row.video_p50_watched_actions[0].value)}`);
    if (row.video_p75_watched_actions?.length) lines.push(`- **Video 75%**: ${formatNumber(row.video_p75_watched_actions[0].value)}`);
    if (row.video_p100_watched_actions?.length) lines.push(`- **Video 100%**: ${formatNumber(row.video_p100_watched_actions[0].value)}`);
    // Actions and conversions
    if (row.actions?.length) {
      lines.push(`- **Actions**:`);
      for (const action of row.actions.slice(0, 15)) {
        lines.push(`  - ${action.action_type}: ${formatNumber(action.value)}`);
      }
    }
    if (row.conversions?.length) {
      lines.push(`- **Conversions**:`);
      for (const conv of row.conversions.slice(0, 10)) {
        lines.push(`  - ${conv.action_type}: ${formatNumber(conv.value)}`);
      }
    }
    if (row.cost_per_action_type?.length) {
      lines.push(`- **Cost per Action**:`);
      for (const cpa of row.cost_per_action_type.slice(0, 10)) {
        lines.push(`  - ${cpa.action_type}: $${parseFloat(cpa.value).toFixed(2)}`);
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}

export function registerInsightsTools(server: McpServer, client: MetaApiClient): void {
  // ─── Account Insights ──────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_account_insights",
    {
      title: "Get Ad Account Insights",
      description: `Gets performance insights for a Meta ad account.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - date_preset (string): Date range preset (default: last_30d)
  - since (string, optional): Custom start date YYYY-MM-DD (overrides date_preset)
  - until (string, optional): Custom end date YYYY-MM-DD
  - breakdowns (string[], optional): Segment by age, gender, country, device_platform, platform_position, etc.

Returns comprehensive metrics including:
  Performance: impressions, reach, clicks, spend, frequency, unique_clicks
  Cost: cpm, cpc, cpp, ctr, cost_per_action_type, cost_per_conversion, cost_per_inline_link_click, cost_per_outbound_click, cost_per_thruplay
  Engagement: actions, inline_link_clicks, inline_link_click_ctr, inline_post_engagement, outbound_clicks, outbound_clicks_ctr, social_spend
  Conversions: conversions, conversion_values, purchase_roas
  Video: video_play_actions, video_avg_time_watched_actions, video_thruplay_watched_actions, video_p25/p50/p75/p95/p100_watched_actions
  Quality: quality_ranking, engagement_rate_ranking, conversion_rate_ranking`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          date_preset: DatePresetSchema,
          since: z.string().optional().describe("Start date YYYY-MM-DD"),
          until: z.string().optional().describe("End date YYYY-MM-DD"),
          breakdowns: BreakdownSchema,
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
    async ({ ad_account_id, date_preset, since, until, breakdowns, response_format }) => {
      try {
        const params: Record<string, unknown> = {
          fields: INSIGHT_FIELDS + ",account_id,account_name",
          level: "account",
        };
        if (since && until) {
          params.time_range = { since, until };
        } else {
          params.date_preset = date_preset;
        }
        if (breakdowns?.length) params.breakdowns = breakdowns.join(",");

        const data = await client.get<MetaPaginatedResponse<InsightData>>(
          `/${ad_account_id}/insights`,
          params
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No insights data found for the specified period." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data.data, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: truncate(
                formatInsightsMarkdown(data.data, "Account", date_preset, breakdowns),
                "insights"
              ),
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Campaign Insights ────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_campaign_insights",
    {
      title: "Get Campaign Insights",
      description: `Gets performance insights for campaigns in a Meta ad account.

Args:
  - ad_account_id (string): Ad account ID
  - campaign_id (string, optional): Specific campaign ID (omit for all campaigns)
  - date_preset (string): Date range preset (default: last_30d)
  - since (string, optional): Custom start date YYYY-MM-DD
  - until (string, optional): Custom end date YYYY-MM-DD
  - breakdowns (string[], optional): Segment by age, gender, country, device_platform, etc.

Returns per-campaign spend, impressions, clicks, CTR, and actions.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          campaign_id: z.string().optional().describe("Specific campaign (omit for all)"),
          date_preset: DatePresetSchema,
          since: z.string().optional(),
          until: z.string().optional(),
          breakdowns: BreakdownSchema,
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
    async ({ ad_account_id, campaign_id, date_preset, since, until, breakdowns, response_format }) => {
      try {
        const parentId = campaign_id ?? ad_account_id;
        const params: Record<string, unknown> = {
          fields: INSIGHT_FIELDS + ",campaign_id,campaign_name",
          level: "campaign",
        };
        if (since && until) {
          params.time_range = { since, until };
        } else {
          params.date_preset = date_preset;
        }
        if (breakdowns?.length) params.breakdowns = breakdowns.join(",");

        const data = await client.get<MetaPaginatedResponse<InsightData>>(
          `/${parentId}/insights`,
          params
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No campaign insights found for the specified period." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data.data, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: truncate(
                formatInsightsMarkdown(data.data, "Campaign", date_preset, breakdowns),
                "campaign insights"
              ),
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Ad Set Insights ──────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_adset_insights",
    {
      title: "Get Ad Set Insights",
      description: `Gets performance insights for ad sets.

Args:
  - ad_account_id (string): Ad account ID (use for all ad sets)
  - adset_id (string, optional): Specific ad set ID
  - campaign_id (string, optional): All ad sets in a campaign
  - date_preset (string): Date range preset (default: last_30d)
  - since / until (string, optional): Custom date range YYYY-MM-DD
  - breakdowns (string[], optional): age, gender, country, device_platform, etc.

Provide ad_account_id or campaign_id or adset_id.`,
      inputSchema: z
        .object({
          ad_account_id: z.string().optional(),
          adset_id: z.string().optional(),
          campaign_id: z.string().optional(),
          date_preset: DatePresetSchema,
          since: z.string().optional(),
          until: z.string().optional(),
          breakdowns: BreakdownSchema,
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
    async ({ ad_account_id, adset_id, campaign_id, date_preset, since, until, breakdowns, response_format }) => {
      try {
        const parentId = adset_id ?? campaign_id ?? ad_account_id;
        if (!parentId) {
          return {
            content: [{ type: "text", text: "Error: Provide adset_id, campaign_id, or ad_account_id." }], isError: true,
          };
        }

        const params: Record<string, unknown> = {
          fields: INSIGHT_FIELDS + ",adset_id,adset_name,campaign_id,campaign_name",
          level: "adset",
        };
        if (since && until) {
          params.time_range = { since, until };
        } else {
          params.date_preset = date_preset;
        }
        if (breakdowns?.length) params.breakdowns = breakdowns.join(",");

        const data = await client.get<MetaPaginatedResponse<InsightData>>(
          `/${parentId}/insights`,
          params
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No ad set insights found for the specified period." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data.data, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: truncate(
                formatInsightsMarkdown(data.data, "Ad Set", date_preset, breakdowns),
                "ad set insights"
              ),
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Ad Insights ──────────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_ad_insights",
    {
      title: "Get Ad Insights",
      description: `Gets performance insights at the individual ad level.

Args:
  - ad_account_id (string, optional): All ads in account
  - campaign_id (string, optional): All ads in campaign
  - adset_id (string, optional): All ads in ad set
  - ad_id (string, optional): Specific ad
  - date_preset (string): Date range preset (default: last_30d)
  - since / until (string, optional): Custom date range YYYY-MM-DD
  - breakdowns (string[], optional): age, gender, country, device_platform, etc.

Provide one of: ad_id, adset_id, campaign_id, or ad_account_id.`,
      inputSchema: z
        .object({
          ad_account_id: z.string().optional(),
          campaign_id: z.string().optional(),
          adset_id: z.string().optional(),
          ad_id: z.string().optional(),
          date_preset: DatePresetSchema,
          since: z.string().optional(),
          until: z.string().optional(),
          breakdowns: BreakdownSchema,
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
    async ({ ad_account_id, campaign_id, adset_id, ad_id, date_preset, since, until, breakdowns, response_format }) => {
      try {
        const parentId = ad_id ?? adset_id ?? campaign_id ?? ad_account_id;
        if (!parentId) {
          return {
            content: [{ type: "text", text: "Error: Provide ad_id, adset_id, campaign_id, or ad_account_id." }], isError: true,
          };
        }

        const params: Record<string, unknown> = {
          fields: INSIGHT_FIELDS + ",ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name",
          level: "ad",
        };
        if (since && until) {
          params.time_range = { since, until };
        } else {
          params.date_preset = date_preset;
        }
        if (breakdowns?.length) params.breakdowns = breakdowns.join(",");

        const data = await client.get<MetaPaginatedResponse<InsightData>>(
          `/${parentId}/insights`,
          params
        );

        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No ad-level insights found for the specified period." }] };
        }

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data.data, null, 2) }] };
        }

        return {
          content: [
            {
              type: "text",
              text: truncate(
                formatInsightsMarkdown(data.data, "Ad", date_preset, breakdowns),
                "ad insights"
              ),
            },
          ],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Performance Trend ─────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_performance_trend",
    {
      title: "Get Performance Trend",
      description: `Analyzes how ad performance metrics change over time — a time-series view per campaign, ad set, or ad.

Fetches daily insights and compares the first vs second half of the period for spend, the primary result action, CPA, and CTR, producing an improving / stable / declining verdict per entity.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - level (string): "campaign" (default), "adset", "ad", or "account"
  - date_preset (string): Date range preset (default: last_30d)
  - since / until (string, optional): Custom date range YYYY-MM-DD
  - limit (number): Max entities to report, ranked by spend (default 10, max 50)`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          level: z.enum(["account", "campaign", "adset", "ad"]).default("campaign"),
          date_preset: DatePresetSchema,
          since: z.string().optional(),
          until: z.string().optional(),
          limit: z.number().int().min(1).max(50).default(10),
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
    async ({ ad_account_id, level, date_preset, since, until, limit, response_format }) => {
      try {
        const idField = level === "campaign" ? "campaign" : level === "adset" ? "adset" : level === "ad" ? "ad" : null;
        const nameField = idField ? `${idField}_name` : null;
        const params: Record<string, unknown> = {
          fields: [
            "date_start",
            idField ? `${idField}_id` : null,
            nameField,
            "impressions",
            "clicks",
            "spend",
            "ctr",
            "cpc",
            "cpm",
            "reach",
            "actions",
            "cost_per_action_type",
          ]
            .filter(Boolean)
            .join(","),
          level,
          time_increment: 1,
          limit: 500,
        };
        if (since && until) {
          params.time_range = { since, until };
        } else {
          params.date_preset = date_preset;
        }

        const data = await client.get<MetaPaginatedResponse<InsightData & Record<string, string>>>(
          `/${ad_account_id}/insights`,
          params
        );
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No insights found for the specified period." }] };
        }

        // Group daily rows by entity
        const groups = new Map<string, { name: string; rows: InsightData[] }>();
        for (const row of data.data) {
          const key = idField ? String((row as Record<string, string>)[`${idField}_id`] ?? "unknown") : "account";
          const name = nameField ? String((row as Record<string, string>)[nameField] ?? key) : "Ad Account";
          if (!groups.has(key)) groups.set(key, { name, rows: [] });
          groups.get(key)!.rows.push(row);
        }
        for (const g of groups.values()) g.rows.sort((a, b) => a.date_start.localeCompare(b.date_start));

        const num = (v: unknown) => {
          const n = parseFloat(String(v ?? 0));
          return Number.isFinite(n) ? n : 0;
        };
        const actionValue = (row: InsightData, types: string[]) =>
          (row.actions ?? [])
            .filter((a) => types.includes(a.action_type))
            .reduce((s, a) => s + num(a.value), 0);
        const sumField = (rows: InsightData[], f: keyof InsightData) =>
          rows.reduce((s, r) => s + num(r[f]), 0);

        // Pick the dominant result action type across the whole account
        const actionTotals = new Map<string, number>();
        for (const row of data.data) {
          for (const a of row.actions ?? []) {
            if (["link_click", "post_engagement"].includes(a.action_type)) continue;
            actionTotals.set(a.action_type, (actionTotals.get(a.action_type) ?? 0) + num(a.value));
          }
        }
        const resultTypes = [...actionTotals.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([t]) => t);

        interface EntityTrend {
          id: string;
          name: string;
          spend: number;
          results: number;
          cpa: number | null;
          verdict: "improving" | "stable" | "declining";
          detail: string;
          daily: Array<{ date: string; spend: number; results: number }>;
        }

        const trends: EntityTrend[] = [...groups.entries()]
          .map(([id, g]) => {
            const half = Math.ceil(g.rows.length / 2);
            const first = g.rows.slice(0, half);
            const second = g.rows.slice(half);
            const spend1 = sumField(first, "spend");
            const spend2 = sumField(second, "spend");
            const res1 = first.reduce((s, r) => s + actionValue(r, resultTypes), 0);
            const res2 = second.reduce((s, r) => s + actionValue(r, resultTypes), 0);
            const cpa1 = res1 > 0 ? spend1 / res1 : null;
            const cpa2 = res2 > 0 ? spend2 / res2 : null;
            const ctr1 = spend1 > 0 ? (sumField(first, "clicks") / (sumField(first, "impressions") || 1)) * 100 : 0;
            const ctr2 = spend2 > 0 ? (sumField(second, "clicks") / (sumField(second, "impressions") || 1)) * 100 : 0;

            const pct = (a: number, b: number) => (b !== 0 ? ((a - b) / Math.abs(b)) * 100 : a !== 0 ? 100 : 0);
            const spendDelta = pct(spend2, spend1);
            const resDelta = pct(res2, res1);
            const cpaDelta = cpa1 != null && cpa2 != null ? pct(cpa2, cpa1) : 0;
            const ctrDelta = pct(ctr2, ctr1);

            // Score: lower CPA & higher results & higher CTR & stable/up spend = improving
            let score = 0;
            if (cpaDelta < -10) score += 2;
            else if (cpaDelta > 10) score -= 2;
            if (resDelta > 10) score += 1;
            else if (resDelta < -10) score -= 1;
            if (ctrDelta > 10) score += 1;
            else if (ctrDelta < -10) score -= 1;
            if (Math.abs(spendDelta) <= 20) score += 0.5; // stable spend is neutral-positive
            const verdict: EntityTrend["verdict"] = score >= 1.5 ? "improving" : score <= -1.5 ? "declining" : "stable";

            const fmtPct = (d: number) => `${d > 0 ? "+" : ""}${d.toFixed(0)}%`;
            const detail =
              `2nd half vs 1st: spend ${fmtPct(spendDelta)}, results ${fmtPct(resDelta)}` +
              (cpa1 != null && cpa2 != null ? `, CPA ${fmtPct(cpaDelta)}` : "") +
              `, CTR ${fmtPct(ctrDelta)}`;

            return {
              id,
              name: g.name,
              spend: spend1 + spend2,
              results: res1 + res2,
              cpa: res1 + res2 > 0 ? (spend1 + spend2) / (res1 + res2) : null,
              verdict,
              detail,
              daily: g.rows.map((r) => ({
                date: r.date_start,
                spend: num(r.spend),
                results: actionValue(r, resultTypes),
              })),
            };
          })
          .sort((a, b) => b.spend - a.spend)
          .slice(0, limit);

        if (response_format === "json") {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  { level, period: { preset: since && until ? undefined : date_preset, since, until }, result_action_types: resultTypes, entities: trends },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const verdictIcon = { improving: "▲", stable: "■", declining: "▼" } as const;
        const lines = [
          `# Performance Trend (${level}, ${since && until ? `${since} → ${until}` : date_preset})`,
          "",
          `Primary result actions: ${resultTypes.join(", ") || "none"}`,
          "",
        ];
        for (const t of trends) {
          lines.push(`## ${verdictIcon[t.verdict]} ${t.name} (\`${t.id}\`) — ${t.verdict}`);
          lines.push(`- Spend: ${formatNumber(String(Math.round(t.spend * 100)))} cents | Results: ${formatNumber(String(Math.round(t.results)))}${t.cpa != null ? ` | CPA: ${formatNumber(String(Math.round(t.cpa * 100)))} cents` : ""}`);
          lines.push(`- ${t.detail}`);
          lines.push("");
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "performance trend") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Insights Anomalies ────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_insights_anomalies",
    {
      title: "Get Insights Anomalies",
      description: `Flags days where ad performance metrics deviate significantly from their period median — spikes or drops worth investigating.

Compares each day's spend, impressions, clicks, primary results, and CPA against the median across the period and reports deviations beyond the threshold.

Args:
  - ad_account_id (string): Ad account ID
  - level (string): "account" (default), "campaign", "adset", or "ad"
  - date_preset (string): Date range preset (default: last_30d)
  - since / until (string, optional): Custom date range YYYY-MM-DD
  - threshold_pct (number): Deviation % to flag (default 50)
  - limit (number): Max anomaly rows (default 50)`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          level: z.enum(["account", "campaign", "adset", "ad"]).default("account"),
          date_preset: DatePresetSchema,
          since: z.string().optional(),
          until: z.string().optional(),
          threshold_pct: z.number().min(10).max(500).default(50),
          limit: z.number().int().min(1).max(200).default(50),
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
    async ({ ad_account_id, level, date_preset, since, until, threshold_pct, limit, response_format }) => {
      try {
        const idField = level === "campaign" ? "campaign" : level === "adset" ? "adset" : level === "ad" ? "ad" : null;
        const nameField = idField ? `${idField}_name` : null;
        const params: Record<string, unknown> = {
          fields: [
            "date_start",
            idField ? `${idField}_id` : null,
            nameField,
            "impressions",
            "clicks",
            "spend",
            "actions",
          ]
            .filter(Boolean)
            .join(","),
          level,
          time_increment: 1,
          limit: 500,
        };
        if (since && until) {
          params.time_range = { since, until };
        } else {
          params.date_preset = date_preset;
        }

        const data = await client.get<MetaPaginatedResponse<InsightData & Record<string, string>>>(
          `/${ad_account_id}/insights`,
          params
        );
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No insights found for the specified period." }] };
        }

        const num = (v: unknown) => {
          const n = parseFloat(String(v ?? 0));
          return Number.isFinite(n) ? n : 0;
        };
        const resultsOf = (row: InsightData) =>
          (row.actions ?? [])
            .filter((a) => !["link_click", "post_engagement", "page_engagement"].includes(a.action_type))
            .reduce((s, a) => s + num(a.value), 0);

        // Group rows: entity -> date -> metrics
        const groups = new Map<string, { name: string; days: Map<string, { spend: number; impressions: number; clicks: number; results: number }> }>();
        for (const row of data.data) {
          const key = idField ? String((row as Record<string, string>)[`${idField}_id`] ?? "unknown") : "account";
          const name = nameField ? String((row as Record<string, string>)[nameField] ?? key) : "Ad Account";
          if (!groups.has(key)) groups.set(key, { name, days: new Map() });
          const g = groups.get(key)!;
          g.days.set(row.date_start, {
            spend: num(row.spend),
            impressions: num(row.impressions),
            clicks: num(row.clicks),
            results: resultsOf(row),
          });
        }

        const median = (vals: number[]) => {
          const s = [...vals].sort((a, b) => a - b);
          const mid = Math.floor(s.length / 2);
          return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
        };

        interface Anomaly {
          entity: string;
          date: string;
          metric: string;
          value: number;
          median: number;
          deviation_pct: number;
        }
        const anomalies: Anomaly[] = [];
        const METRICS = ["spend", "impressions", "clicks", "results"] as const;

        for (const [id, g] of groups) {
          for (const metric of METRICS) {
            const vals = [...g.days.values()].map((d) => d[metric]);
            const med = median(vals);
            if (med <= 0) continue; // nothing to compare against
            for (const [date, d] of g.days) {
              const v = d[metric];
              if (v === 0 && metric !== "spend") continue;
              const dev = ((v - med) / med) * 100;
              if (Math.abs(dev) >= threshold_pct) {
                anomalies.push({
                  entity: level === "account" ? "Ad Account" : `${g.name} (\`${id}\`)`,
                  date,
                  metric,
                  value: v,
                  median: med,
                  deviation_pct: Math.round(dev * 10) / 10,
                });
              }
            }
          }
        }
        anomalies.sort((a, b) => Math.abs(b.deviation_pct) - Math.abs(a.deviation_pct));
        const top = anomalies.slice(0, limit);

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify({ level, threshold_pct, anomalies: top, total: anomalies.length }, null, 2) }] };
        }
        if (!top.length) {
          return { content: [{ type: "text", text: `No anomalies: all metrics stayed within ±${threshold_pct}% of the period median.` }] };
        }
        const lines = [`# Insights Anomalies (${top.length}${anomalies.length > top.length ? ` of ${anomalies.length}` : ""}, threshold ±${threshold_pct}%)`, ""];
        for (const a of top) {
          const arrow = a.deviation_pct > 0 ? "▲" : "▼";
          lines.push(`- ${arrow} **${a.date}** ${a.entity} — ${a.metric}: ${formatNumber(String(Math.round(a.value)))} vs median ${formatNumber(String(Math.round(a.median)))} (${a.deviation_pct > 0 ? "+" : ""}${a.deviation_pct}%)`);
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "insights anomalies") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Auction Rankings ──────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_auction_rankings",
    {
      title: "Get Auction Rankings",
      description: `Gets ad relevance diagnostics — quality, engagement rate, and conversion rate rankings — for ads in the period.

Rankings compare each ad against others competing in the same auctions: ABOVE_AVERAGE / AVERAGE / BELOW_AVERAGE / ABOVE_AVERAGE_35 etc. Low rankings mean the ad is losing auctions on relevance or engagement, hurting delivery and cost.

Args:
  - ad_account_id (string, optional): All ads in account
  - campaign_id / adset_id / ad_id (string, optional): Scope to one entity
  - date_preset (string): Date range preset (default: last_30d)
  - since / until (string, optional): Custom date range YYYY-MM-DD`,
      inputSchema: z
        .object({
          ad_account_id: z.string().optional(),
          campaign_id: z.string().optional(),
          adset_id: z.string().optional(),
          ad_id: z.string().optional(),
          date_preset: DatePresetSchema,
          since: z.string().optional(),
          until: z.string().optional(),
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
    async ({ ad_account_id, campaign_id, adset_id, ad_id, date_preset, since, until, response_format }) => {
      try {
        const parentId = ad_id ?? adset_id ?? campaign_id ?? ad_account_id;
        if (!parentId) {
          return {
            content: [{ type: "text", text: "Error: Provide ad_id, adset_id, campaign_id, or ad_account_id." }],
            isError: true,
          };
        }

        const params: Record<string, unknown> = {
          fields:
            "date_start,ad_id,ad_name,impressions,spend,quality_ranking,engagement_rate_ranking,conversion_rate_ranking",
          level: "ad",
          limit: 200,
        };
        if (since && until) {
          params.time_range = { since, until };
        } else {
          params.date_preset = date_preset;
        }

        const data = await client.get<MetaPaginatedResponse<InsightData & { ad_id?: string; ad_name?: string }>>(
          `/${parentId}/insights`,
          params
        );
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No ad-level insights found for the specified period." }] };
        }

        // Keep the most recent row per ad
        const latest = new Map<string, InsightData & { ad_id?: string; ad_name?: string }>();
        for (const row of data.data) {
          const key = row.ad_id ?? "unknown";
          const prev = latest.get(key);
          if (!prev || row.date_start > prev.date_start) latest.set(key, row);
        }
        const rows = [...latest.values()].sort(
          (a, b) => parseFloat(b.spend ?? "0") - parseFloat(a.spend ?? "0")
        );

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
        }

        const rankLabel = (v?: string) => {
          if (!v) return "—";
          return v.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
        };
        const lines = [`# Auction Rankings (${rows.length} ads)`, ""];
        lines.push("| Ad | Quality | Engagement | Conversion | Spend |");
        lines.push("|---|---|---|---|---|");
        for (const r of rows) {
          lines.push(
            `| ${truncateField(r.ad_name ?? r.ad_id ?? "?", 40)} | ${rankLabel(r.quality_ranking)} | ${rankLabel(r.engagement_rate_ranking)} | ${rankLabel(r.conversion_rate_ranking)} | ${r.spend ?? "0"} |`
          );
        }
        lines.push("");
        lines.push("Rankings: ABOVE_AVERAGE > AVERAGE > BELOW_AVERAGE. BELOW_AVERAGE on conversion rate usually means the post-click experience doesn't match the ad promise.");
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "auction rankings") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // ─── Advertiser Context ────────────────────────────────────────────────────
  server.registerTool(
    "meta_get_advertiser_context",
    {
      title: "Get Advertiser Context",
      description: `Builds an overview of the ad account's business context and marketing funnel for the period — account info, headline metrics, funnel stages (impressions → clicks → link clicks → landing page views → results), and per-objective performance.

Use this as a starting point before deeper analysis: it summarizes what the account is doing and where the funnel leaks.

Args:
  - ad_account_id (string): Ad account ID (e.g., act_123456789)
  - date_preset (string): Date range preset (default: last_30d)
  - since / until (string, optional): Custom date range YYYY-MM-DD`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          date_preset: DatePresetSchema,
          since: z.string().optional(),
          until: z.string().optional(),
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
    async ({ ad_account_id, date_preset, since, until, response_format }) => {
      try {
        const rangeParams: Record<string, unknown> =
          since && until ? { time_range: { since, until } } : { date_preset };

        const [account, insights, campaigns] = await Promise.all([
          client.get<Record<string, unknown>>(`/${ad_account_id}`, {
            fields: "name,account_id,currency,timezone_name,spend_cap,amount_spent,balance",
          }),
          client.get<MetaPaginatedResponse<InsightData>>(`/${ad_account_id}/insights`, {
            fields: [
              "impressions",
              "reach",
              "frequency",
              "clicks",
              "inline_link_clicks",
              "outbound_clicks",
              "spend",
              "cpm",
              "cpc",
              "ctr",
              "actions",
              "cost_per_action_type",
            ].join(","),
            level: "account",
            ...rangeParams,
          }),
          client.get<MetaPaginatedResponse<Record<string, unknown>>>(`/${ad_account_id}/campaigns`, {
            fields: "name,objective,status,effective_status,daily_budget,lifetime_budget",
            limit: 100,
          }),
        ]);

        const row = insights.data?.[0];
        const num = (v: unknown) => {
          const n = parseFloat(String(v ?? 0));
          return Number.isFinite(n) ? n : 0;
        };
        const actionValue = (types: string[]) =>
          (row?.actions ?? [])
            .filter((a) => types.includes(a.action_type))
            .reduce((s, a) => s + num(a.value), 0);
        const actionCost = (types: string[]) =>
          (row?.cost_per_action_type ?? [])
            .filter((a) => types.includes(a.action_type))
            .reduce((s, a) => s + num(a.value), 0);

        // Group campaigns by objective for the funnel summary
        const byObjective = new Map<string, { total: number; active: number; spend: number }>();
        for (const c of campaigns.data ?? []) {
          const obj = String(c.objective ?? "unknown");
          const g = byObjective.get(obj) ?? { total: 0, active: 0, spend: 0 };
          g.total += 1;
          if (["ACTIVE", "CAMPAIGN_PAUSED"].includes(String(c.effective_status))) g.active += 1;
          g.spend += num(c.daily_budget) + num(c.lifetime_budget);
          byObjective.set(obj, g);
        }

        const funnel = [
          { stage: "Impressions", value: num(row?.impressions) },
          { stage: "Clicks", value: num(row?.clicks) },
          { stage: "Link clicks", value: num(row?.inline_link_clicks ?? row?.clicks) },
          { stage: "Landing page views", value: actionValue(["landing_page_view"]) },
        ];
        // Result actions = everything that isn't engagement/navigation noise
        const resultActions = (row?.actions ?? []).filter(
          (a) => !["link_click", "post_engagement", "page_engagement", "landing_page_view"].includes(a.action_type)
        );
        const resultsTotal = resultActions.reduce((s, a) => s + num(a.value), 0);
        if (resultsTotal > 0) funnel.push({ stage: "Results", value: resultsTotal });

        const context = {
          account: {
            id: ad_account_id,
            name: account.name,
            currency: account.currency,
            timezone: account.timezone_name,
            spend_cap: account.spend_cap,
            amount_spent: account.amount_spent,
            balance: account.balance,
          },
          period: since && until ? { since, until } : { preset: date_preset },
          headline: {
            spend: num(row?.spend),
            impressions: num(row?.impressions),
            reach: num(row?.reach),
            frequency: num(row?.frequency),
            clicks: num(row?.clicks),
            cpm: num(row?.cpm),
            cpc: num(row?.cpc),
            ctr: num(row?.ctr),
          },
          funnel,
          result_actions: resultActions.sort((a, b) => num(b.value) - num(a.value)).slice(0, 10),
          campaigns_by_objective: [...byObjective.entries()].map(([objective, g]) => ({
            objective,
            campaigns: g.total,
            active: g.active,
            configured_budget: g.spend,
          })),
        };

        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(context, null, 2) }] };
        }

        const lines = [
          `# Advertiser Context — ${account.name ?? ad_account_id}`,
          `**Account**: ${account.account_id ?? ad_account_id} | **Currency**: ${account.currency ?? "?"} | **Timezone**: ${account.timezone_name ?? "?"}`,
          `**Period**: ${since && until ? `${since} → ${until}` : date_preset}`,
          "",
          "## Headline",
          `- Spend: $${num(row?.spend).toFixed(2)} | Impressions: ${formatNumber(String(Math.round(num(row?.impressions))))} | Reach: ${formatNumber(String(Math.round(num(row?.reach))))}`,
          `- Clicks: ${formatNumber(String(Math.round(num(row?.clicks))))} | CTR: ${num(row?.ctr).toFixed(2)}% | CPC: $${num(row?.cpc).toFixed(2)} | CPM: $${num(row?.cpm).toFixed(2)}`,
          "",
          "## Funnel",
        ];
        for (const f of funnel) {
          const pct = funnel[0].value > 0 ? ((f.value / funnel[0].value) * 100).toFixed(1) : "—";
          lines.push(`- ${f.stage}: ${formatNumber(String(Math.round(f.value)))} (${pct}% of impressions)`);
        }
        lines.push("");
        if (context.result_actions.length) {
          lines.push("## Result actions");
          for (const a of context.result_actions.slice(0, 8)) {
            lines.push(`- ${a.action_type}: ${formatNumber(a.value)}${actionCost([a.action_type]) > 0 ? ` (avg $${(actionCost([a.action_type]) / Math.max(num(a.value), 1)).toFixed(2)})` : ""}`);
          }
          lines.push("");
        }
        lines.push("## Campaigns by objective");
        for (const o of context.campaigns_by_objective) {
          lines.push(`- ${o.objective}: ${o.campaigns} campaigns (${o.active} active)`);
        }
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "advertiser context") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
