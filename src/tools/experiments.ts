import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MetaApiClient } from "../services/api.js";
import { errorResult, truncate, formatDate, buildPaginationNote, ResponseFormatSchema } from "../services/utils.js";
import { MetaPaginatedResponse } from "../types.js";

// Meta Marketing API "Ad Study" surface — split tests (A/B) and lift studies.
// Official Ads MCP parity: ads_experiment_* (7 tools collapse into 5 here —
// one create handles both SPLIT_TEST and LIFT via the type parameter).
//
// Public API shape (verified against facebook-python-business-sdk):
//   create: POST /{business_id}/ad_studies  (also /{user_id}/ad_studies)
//   list:   GET  /act_{id}/ad_studies
//   read:   GET  /{study_id}
//   update: POST /{study_id}
//   delete: DELETE /{study_id}
// Cells carry treatment_percentage/control_percentage plus entity lists
// (campaigns/adsets/ads/adaccounts ids). Times are unix timestamps.

const STUDY_FIELDS = "id,name,description,type,start_time,end_time,cooldown_start_time,observation_end_time,created_time,updated_time,created_by,updated_by,confidence_level,results_first_available_date,cells,objectives,business,results";

const CellSchema = z.object({
  name: z.string().describe("Cell name, e.g. 'Control' or 'Variant B'"),
  treatment_percentage: z.number().min(10).max(100).optional().describe("Share of audience in this cell (min 10; all cells must sum to <= 100)"),
  control_percentage: z.number().min(0).max(100).optional(),
  campaigns: z.array(z.string()).optional().describe("Campaign IDs in this cell"),
  adsets: z.array(z.string()).optional().describe("Ad set IDs in this cell"),
  ads: z.array(z.string()).optional().describe("Ad IDs in this cell"),
  adaccounts: z.array(z.string()).optional().describe("Ad account IDs in this cell"),
}).strict();

const ObjectiveSchema = z.object({
  type: z.enum(["BRAND", "BRANDLIFT", "CONVERSIONS", "FTL", "MAE", "MAI", "SALES"]).describe("Objective type"),
  is_primary: z.boolean().optional().describe("Primary KPI determines the winner"),
  name: z.string().optional(),
}).strict();

function dateToUnix(date: string): number {
  // YYYY-MM-DD -> unix timestamp at midnight UTC. Meta interprets the schedule
  // in the ad account timezone; midnight UTC is within a few hours of that and
  // is what most API examples use.
  return Math.floor(new Date(`${date}T00:00:00Z`).getTime() / 1000);
}

interface StudyCell {
  id?: string;
  name?: string;
  treatment_percentage?: number;
  control_percentage?: number;
  ad_entities_count?: number;
}

interface Study {
  id: string;
  name?: string;
  description?: string;
  type?: string;
  start_time?: string;
  end_time?: string;
  created_time?: string;
  updated_time?: string;
  confidence_level?: number;
  results_first_available_date?: string;
  cells?: StudyCell[];
  objectives?: Array<{ type?: string; name?: string; is_primary?: boolean; results?: string }>;
  results?: unknown;
}

function formatStudy(study: Study): string[] {
  const lines = [`## ${study.name ?? study.id}`];
  lines.push(`- **ID**: ${study.id}${study.type ? ` · **Type**: ${study.type}` : ""}`);
  if (study.start_time || study.end_time) {
    lines.push(`- **Schedule**: ${study.start_time ? formatDate(study.start_time) : "?"} → ${study.end_time ? formatDate(study.end_time) : "?"}`);
  }
  if (study.confidence_level !== undefined) lines.push(`- **Confidence level**: ${study.confidence_level}`);
  if (study.results_first_available_date) lines.push(`- **Results available**: ${study.results_first_available_date}`);
  if (study.cells?.length) {
    lines.push(`- **Cells**:`);
    for (const cell of study.cells) {
      const pct = cell.treatment_percentage !== undefined ? ` — treatment ${cell.treatment_percentage}%` : "";
      const count = cell.ad_entities_count !== undefined ? ` · ${cell.ad_entities_count} entities` : "";
      lines.push(`  - ${cell.name ?? cell.id}${pct}${count}`);
    }
  }
  if (study.objectives?.length) {
    lines.push(`- **Objectives**:`);
    for (const obj of study.objectives) {
      lines.push(`  - ${obj.type ?? "?"}${obj.is_primary ? " (primary)" : ""}${obj.name ? ` — ${obj.name}` : ""}`);
    }
  }
  if (study.results) {
    lines.push(`- **Results**: ${JSON.stringify(study.results)}`);
  }
  return lines;
}

export function registerExperimentTools(server: McpServer, client: MetaApiClient): void {
  server.registerTool(
    "meta_create_experiment",
    {
      title: "Create Experiment (A/B Split Test or Lift Study)",
      description: `Creates an ad experiment — a split test (A/B test) or a lift study — through the Marketing API's Ad Study surface.

Args:
  - ad_account_id (string): Ad account ID (act_...); the owning business is resolved automatically
  - business_id (string, optional): Override the business the study is created under
  - type (string): SPLIT_TEST (compare variants on mutually exclusive audiences), LIFT (measure incremental lift), or GEO_LIFT (geographic holdout)
  - name (string): Study name
  - description (string, optional)
  - start_time / end_time (string): YYYY-MM-DD dates; the study starts/ends at midnight
  - cells (array, required): At least 2 cells for a split test. Each: {name, treatment_percentage, campaigns?/adsets?/ads? ids}. treatment_percentage min 10, all cells sum to <= 100
  - objectives (array, optional): KPIs — [{type: CONVERSIONS|BRANDLIFT|..., is_primary: true}]. The primary objective determines the winner
  - confidence_level (number, optional)

Entities in cells must already exist (published campaigns, ad sets, or ads). Test one variable at a time or results are unattributable.`,
      inputSchema: z
        .object({
          ad_account_id: z.string(),
          business_id: z.string().optional(),
          type: z.enum(["SPLIT_TEST", "LIFT", "GEO_LIFT"]),
          name: z.string(),
          description: z.string().optional(),
          start_time: z.string().describe("YYYY-MM-DD"),
          end_time: z.string().describe("YYYY-MM-DD"),
          cells: z.array(CellSchema).min(1),
          objectives: z.array(ObjectiveSchema).optional(),
          confidence_level: z.number().min(0).max(1).optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ ad_account_id, business_id, type, name, description, start_time, end_time, cells, objectives, confidence_level, response_format }) => {
      try {
        let bizId = business_id;
        if (!bizId) {
          const acct = await client.get<{ business?: { id: string } }>(`/${ad_account_id}`, { fields: "business" });
          bizId = acct.business?.id;
          if (!bizId) {
            return {
              content: [{ type: "text", text: `Could not resolve a business for ${ad_account_id}. Pass business_id explicitly — studies are created under a business.` }],
              isError: true,
            };
          }
        }

        const body: Record<string, unknown> = {
          type,
          name,
          start_time: dateToUnix(start_time),
          end_time: dateToUnix(end_time),
          cells: cells.map((cell) => {
            const out: Record<string, unknown> = { name: cell.name };
            if (cell.treatment_percentage !== undefined) out.treatment_percentage = cell.treatment_percentage;
            if (cell.control_percentage !== undefined) out.control_percentage = cell.control_percentage;
            for (const key of ["campaigns", "adsets", "ads", "adaccounts"] as const) {
              if (cell[key]?.length) out[key] = cell[key];
            }
            return out;
          }),
        };
        if (description) body.description = description;
        if (objectives?.length) body.objectives = objectives;
        if (confidence_level !== undefined) body.confidence_level = confidence_level;

        const result = await client.post<{ id: string }>(`/${bizId}/ad_studies`, body);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return {
          content: [{ type: "text", text: `# Experiment created\n\n- **ID**: ${result.id}\n- **Name**: ${name}\n- **Type**: ${type}\n- **Schedule**: ${start_time} → ${end_time}\n\nUse meta_get_experiment with the ID to inspect cells and objectives.` }],
        };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_list_experiments",
    {
      title: "List Experiments",
      description: `Lists ad studies (split tests and lift studies) visible to an ad account.

Args:
  - ad_account_id (string): Ad account ID
  - limit (number): Max results (default 25)
  - after (string, optional): Pagination cursor`,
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
        const params: Record<string, unknown> = { limit, fields: STUDY_FIELDS };
        if (after) params.after = after;
        const data = await client.get<MetaPaginatedResponse<Study>>(`/${ad_account_id}/ad_studies`, params);
        if (!data.data?.length) {
          return { content: [{ type: "text", text: "No experiments found for this ad account." }] };
        }
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
        }
        const lines = [`# Experiments (${data.data.length})`, ""];
        for (const study of data.data) {
          lines.push(`- **${study.name ?? study.id}** (${study.type ?? "?"}) — id ${study.id}${study.start_time ? ` · ${formatDate(study.start_time)}` : ""}`);
        }
        const next = data.paging?.cursors?.after;
        if (next) lines.push("", buildPaginationNote(data.data.length, next));
        return { content: [{ type: "text", text: truncate(lines.join("\n"), "experiments") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_get_experiment",
    {
      title: "Get Experiment",
      description: `Reads one ad study (split test or lift study) by ID: name, type, schedule, cells, objectives, and confidence level.

Args:
  - study_id (string): The study ID returned by meta_create_experiment or meta_list_experiments — not a campaign/ad set/ad ID`,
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
        const study = await client.get<Study>(`/${study_id}`, { fields: STUDY_FIELDS });
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(study, null, 2) }] };
        }
        return { content: [{ type: "text", text: truncate(formatStudy(study).join("\n"), "experiment") }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_update_experiment",
    {
      title: "Update Experiment",
      description: `Updates an ad study's name, description, schedule, cells, or objectives. The start date can only change before the test begins.

Args:
  - study_id (string): Study ID
  - name / description (string, optional)
  - start_time / end_time (string, optional): YYYY-MM-DD
  - end_now (boolean, optional): End the test immediately, preserving results collected so far (sets end_time to now). Prefer this over deletion — deleted tests lose all results
  - cells / objectives (array, optional): Full replacement lists
  - confidence_level (number, optional)

Ending or changing a test early reduces the reliability of its results.`,
      inputSchema: z
        .object({
          study_id: z.string(),
          name: z.string().optional(),
          description: z.string().optional(),
          start_time: z.string().optional(),
          end_time: z.string().optional(),
          end_now: z.boolean().optional(),
          cells: z.array(CellSchema).optional(),
          objectives: z.array(ObjectiveSchema).optional(),
          confidence_level: z.number().min(0).max(1).optional(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ study_id, name, description, start_time, end_time, end_now, cells, objectives, confidence_level, response_format }) => {
      try {
        const body: Record<string, unknown> = {};
        if (name) body.name = name;
        if (description) body.description = description;
        if (start_time) body.start_time = dateToUnix(start_time);
        if (end_time) body.end_time = dateToUnix(end_time);
        if (end_now) body.end_time = Math.floor(Date.now() / 1000);
        if (cells) body.cells = cells;
        if (objectives) body.objectives = objectives;
        if (confidence_level !== undefined) body.confidence_level = confidence_level;
        if (!Object.keys(body).length) {
          return { content: [{ type: "text", text: "Nothing to update — pass at least one field." }], isError: true };
        }
        const result = await client.post<{ success?: boolean }>(`/${study_id}`, body);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `# Experiment updated\n\n- **ID**: ${study_id}${end_now ? "\n- Test ended early — results collected so far are preserved." : ""}` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "meta_delete_experiment",
    {
      title: "Delete Experiment",
      description: `Deletes an ad study. This cancels the test WITHOUT preserving any results — to end a test early while keeping results, use meta_update_experiment with end_now instead.

Args:
  - study_id (string): Study ID`,
      inputSchema: z
        .object({
          study_id: z.string(),
          response_format: ResponseFormatSchema,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ study_id, response_format }) => {
      try {
        const result = await client.delete<{ success?: boolean }>(`/${study_id}`);
        if (response_format === "json") {
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        return { content: [{ type: "text", text: `# Experiment deleted\n\n- **ID**: ${study_id} — the test was cancelled and its results are not preserved.` }] };
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
