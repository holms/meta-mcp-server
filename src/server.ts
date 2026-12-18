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
import {
  captureToolError,
  errorReportingEnabled,
} from "./error-reporting.js";
import { instrumentToolErrors } from "./services/tool-errors.js";

export const SERVER_VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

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

  registerPageTools(server, client);
  registerInstagramTools(server, client);
  registerAdsTools(server, client);
  registerAudiencesTools(server, client);
  registerInsightsTools(server, client);
  registerThreadsTools(server, client);
  registerAdLibraryTools(server, client);
  registerConversionTools(server, client);
  registerUtilityTools(server, client);
  registerChartTools(server);
  registerCommerceTools(server, client);
  registerSchedulingTools(server, client);

  return server;
}
