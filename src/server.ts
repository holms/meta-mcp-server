import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MetaApiClient } from "./services/api.js";
import { registerPageTools } from "./tools/pages.js";
import { registerInstagramTools } from "./tools/instagram.js";
import { registerAdsTools } from "./tools/ads.js";
import { registerAudiencesTools } from "./tools/audiences.js";
import { registerInsightsTools } from "./tools/insights.js";
import { registerThreadsTools } from "./tools/threads.js";
import { registerAdLibraryTools } from "./tools/ad_library.js";
import { registerConversionTools } from "./tools/conversions.js";
import { registerUtilityTools } from "./tools/utility.js";
import { registerChartTools } from "./tools/charts.js";
import { registerCommerceTools } from "./tools/commerce.js";
import { registerSchedulingTools } from "./tools/scheduling.js";
import { registerExperimentTools } from "./tools/experiments.js";
import { registerPermissionTools } from "./tools/permissions.js";
import {
  captureToolError,
  errorReportingEnabled,
} from "./error-reporting.js";
import { instrumentToolErrors } from "./services/tool-errors.js";

export const SERVER_VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

type ToolRegistrar = (server: McpServer, client: MetaApiClient) => void;

const TOOLSETS: Record<string, ToolRegistrar> = {
  pages: registerPageTools,
  instagram: registerInstagramTools,
  threads: registerThreadsTools,
  ads: registerAdsTools,
  audiences: registerAudiencesTools,
  insights: registerInsightsTools,
  ad_library: registerAdLibraryTools,
  conversions: registerConversionTools,
  utility: registerUtilityTools,
  charts: (s) => registerChartTools(s),
  commerce: registerCommerceTools,
  scheduling: registerSchedulingTools,
  experiments: registerExperimentTools,
  permissions: registerPermissionTools,
};

/**
 * META_TOOLSETS: comma-separated allowlist of toolsets to register
 * (pages, instagram, threads, ads, audiences, insights, ad_library,
 * conversions, utility, charts, commerce, scheduling, experiments,
 * permissions). Unset = all.
 */
function enabledToolsets(env: NodeJS.ProcessEnv = process.env): ToolRegistrar[] {
  const raw = env.META_TOOLSETS?.trim();
  if (!raw) return Object.values(TOOLSETS);
  const names = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const registrars: ToolRegistrar[] = [];
  for (const name of names) {
    const registrar = TOOLSETS[name];
    if (registrar) {
      registrars.push(registrar);
    } else {
      console.error(`Unknown META_TOOLSETS entry "${name}" (valid: ${Object.keys(TOOLSETS).join(", ")}).`);
    }
  }
  return registrars;
}

/**
 * Build a fully registered MCP server bound to the shared API client. Used for
 * both the stdio transport (one instance for the process lifetime) and the
 * HTTP transport (one instance per request in stateless mode).
 */
export function createServer(client: MetaApiClient): McpServer {
  const server = new McpServer({
    name: "meta-mcp-server",
    version: SERVER_VERSION,
  });
  if (errorReportingEnabled()) instrumentToolErrors(server, captureToolError);

  for (const register of enabledToolsets()) {
    register(server, client);
  }

  return server;
}
