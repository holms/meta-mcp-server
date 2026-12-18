import { createHash, timingSafeEqual } from "node:crypto";
import {
  createServer as createNodeHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  StreamableHTTPServerTransport,
  type StreamableHTTPServerTransportOptions,
} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { MetaApiClient } from "./services/api.js";
import { createServer } from "./server.js";
import { sanitizeTransport } from "./services/redact.js";

export const MAX_HTTP_BODY_BYTES = 1024 * 1024;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function tokenMatches(header: string | undefined, expected: string): boolean {
  const prefix = "Bearer ";
  if (!header || !header.startsWith(prefix)) return false;
  // Hash both sides so the comparison is constant-time regardless of length.
  const provided = createHash("sha256").update(header.slice(prefix.length)).digest();
  const wanted = createHash("sha256").update(expected).digest();
  return timingSafeEqual(provided, wanted);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<Buffer | "too-large"> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_HTTP_BODY_BYTES) return "too-large";
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_HTTP_BODY_BYTES) return "too-large";
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function handleMcpPost(
  client: MetaApiClient,
  req: IncomingMessage,
  res: ServerResponse,
  bindHost: string,
  boundPort: number | undefined
): Promise<void> {
  const body = await readBody(req);
  if (body === "too-large") {
    sendJson(res, 413, { error: "request body too large" });
    return;
  }
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(body.toString("utf8"));
  } catch {
    sendJson(res, 400, { error: "invalid JSON body" });
    return;
  }

  const options: StreamableHTTPServerTransportOptions = {
    // Stateless: a fresh server + transport per request; the shared client
    // keeps the page-token cache across requests.
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  };
  if (boundPort !== undefined && LOOPBACK_HOSTS.has(bindHost)) {
    options.allowedHosts = [
      `localhost:${boundPort}`,
      `127.0.0.1:${boundPort}`,
      `[::1]:${boundPort}`,
    ];
    options.enableDnsRebindingProtection = true;
  }

  const mcpServer = createServer(client);
  const transport = new StreamableHTTPServerTransport(options);
  // Same outbound redaction as stdio: every protocol message passes through
  // the client's output sanitizer.
  sanitizeTransport(transport, client);
  res.on("close", () => {
    void transport.close();
    void mcpServer.close();
  });
  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, parsedBody);
}

async function route(
  client: MetaApiClient,
  token: string,
  bindHost: string,
  boundPort: number | undefined,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;

  if (path === "/healthz" && req.method === "GET") {
    sendJson(res, 200, { status: "ok" });
    return;
  }
  if (path === "/mcp") {
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" });
      res.end();
      return;
    }
    if (!tokenMatches(req.headers.authorization, token)) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    await handleMcpPost(client, req, res, bindHost, boundPort);
    return;
  }
  sendJson(res, 404, { error: "not found" });
}

/** Build the HTTP server without listening; tests use this with port 0. */
export function createHttpServer(client: MetaApiClient, token: string, bindHost = "127.0.0.1") {
  const server = createNodeHttpServer((req: IncomingMessage, res: ServerResponse) => {
    const address = server.address() as AddressInfo | null;
    route(client, token, bindHost, address?.port, req, res).catch((error) => {
      console.error("meta-mcp-server HTTP request failed:", error);
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      else res.destroy();
    });
  });
  return server;
}

export async function startHttpServer(
  client: MetaApiClient,
  token: string,
  host = "127.0.0.1",
  port = 3333
): Promise<ReturnType<typeof createHttpServer>> {
  const server = createHttpServer(client, token, host);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  return server;
}
