#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MetaApiClient } from "./services/api.js";
import { createServer, SERVER_VERSION } from "./server.js";
import { resolveApiKey } from "./op-fallback.js";
import {
  captureFatalError,
  errorReportingEnabled,
  flushErrorReporting,
  initErrorReporting,
} from "./error-reporting.js";
import { sanitizeTransport } from "./services/redact.js";
import { startHttpServer } from "./http-server.js";
import { startContentScheduler } from "./scheduler.js";
import { ThreadsTokenManager } from "./services/threads-token.js";
import { homedir } from "node:os";
import { join } from "node:path";

// Optional Sentry reporting; a no-op unless SENTRY_DSN is set.
await initErrorReporting({ release: `meta-mcp-server@${SERVER_VERSION}` });
if (errorReportingEnabled()) {
  // Exit after a bounded Sentry flush. These handlers replace Node's
  // defaults, so they are installed only when reporting is on.
  const exitAfterFlush = (code: number) => {
    void flushErrorReporting(2000).finally(() => process.exit(code));
  };
  process.on("uncaughtException", (error) => {
    console.error("Uncaught exception:", error);
    captureFatalError("uncaughtException", error);
    exitAfterFlush(1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled promise rejection:", reason);
    captureFatalError("unhandledRejection", reason);
    exitAfterFlush(1);
  });
  process.once("SIGTERM", () => exitAfterFlush(143));
  process.once("SIGINT", () => exitAfterFlush(130));
}

resolveApiKey("META_ACCESS_TOKEN", "op://Development/Meta Access Token/credential");
resolveApiKey("THREADS_ACCESS_TOKEN", "op://Development/Threads Access Token/credential");

const token = process.env.META_ACCESS_TOKEN ?? "";
const adLibraryToken = process.env.META_AD_LIBRARY_TOKEN;

// Threads long-lived tokens last 60 days. The manager refreshes the token
// before expiry (no secret needed: th_refresh_token is self-authorizing) and
// persists it in the state dir, so the chain renews itself indefinitely
// without new consent.
const threadsTokenManager = new ThreadsTokenManager(
  process.env.THREADS_ACCESS_TOKEN,
  process.env.META_SCHEDULER_DIR ?? join(homedir(), ".local", "state", "meta-mcp-server")
);
threadsTokenManager.start();

const client = new MetaApiClient(token, () => threadsTokenManager.getToken(), adLibraryToken, {
  appId: process.env.THREADS_APP_ID,
  appSecret: process.env.THREADS_APP_SECRET,
});

// Optional persistent scheduler for content Meta cannot schedule natively.
// Runs in whichever process has META_SCHEDULER=1; the worker lock keeps a
// single publisher even if several processes share META_SCHEDULER_DIR.
startContentScheduler(client);

const transportMode = (process.env.MCP_TRANSPORT ?? "stdio").toLowerCase();

if (transportMode === "stdio") {
  const server = createServer(client);
  const transport = new StdioServerTransport();
  // Defense-in-depth: redact secrets from every outbound message, including
  // tool results and error text that may embed API URLs carrying tokens.
  sanitizeTransport(transport, client);
  await server.connect(transport);
} else if (transportMode === "http") {
  const httpToken = process.env.MCP_HTTP_TOKEN ?? "";
  if (httpToken.length < 32) {
    console.error(
      "MCP_TRANSPORT=http requires MCP_HTTP_TOKEN to be set (at least 32 characters)."
    );
    process.exit(1);
  }
  const host = process.env.MCP_HTTP_HOST ?? "127.0.0.1";
  const port = Number.parseInt(process.env.MCP_HTTP_PORT ?? "3333", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid MCP_HTTP_PORT "${process.env.MCP_HTTP_PORT}" (expected 1-65535).`);
    process.exit(1);
  }
  const server = await startHttpServer(client, httpToken, host, port);
  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : port;
  console.error(`meta-mcp-server listening on http://${host}:${boundPort}/mcp (POST only)`);
} else {
  console.error(`Unknown MCP_TRANSPORT "${process.env.MCP_TRANSPORT}" (expected "stdio" or "http").`);
  process.exit(1);
}
