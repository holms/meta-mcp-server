import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { MetaApiClient } from "../services/api.js";
import { createHttpServer, MAX_HTTP_BODY_BYTES } from "../http-server.js";

const HTTP_TOKEN = "test-http-bearer-token-0123456789abcdef";
const USER_TOKEN = "USER_TOKEN_SECRET_abc123";

let server: Server;
let baseUrl: string;
const client = new MetaApiClient(USER_TOKEN);

beforeAll(async () => {
  server = createHttpServer(client, HTTP_TOKEN);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
});

function mcpPost(body: unknown, token?: string) {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const rpc = (id: number, method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

describe("http transport routing and auth", () => {
  it("answers healthz without a token", async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("rejects POST /mcp without a token and with a wrong token", async () => {
    const body = rpc(1, "tools/list", {});
    expect((await mcpPost(body)).status).toBe(401);
    expect((await mcpPost(body, "wrong-token")).status).toBe(401);
    expect((await mcpPost(body, HTTP_TOKEN.slice(0, -1))).status).toBe(401);
  });

  it("returns 405 for GET and DELETE on /mcp", async () => {
    expect((await fetch(`${baseUrl}/mcp`)).status).toBe(405);
    expect((await fetch(`${baseUrl}/mcp`, { method: "DELETE" })).status).toBe(405);
  });

  it("returns 404 for unknown paths", async () => {
    expect((await fetch(`${baseUrl}/nope`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/`)).status).toBe(404);
  });

  it("rejects bodies over 1 MB with 413", async () => {
    const big = JSON.stringify({ pad: "x".repeat(MAX_HTTP_BODY_BYTES) });
    const res = await mcpPost(big, HTTP_TOKEN);
    expect(res.status).toBe(413);
  });

  it("rejects invalid JSON with 400", async () => {
    const res = await mcpPost("not json{", HTTP_TOKEN);
    expect(res.status).toBe(400);
  });
});

describe("http transport MCP", () => {
  it("lists tools over POST /mcp with the bearer token", async () => {
    const res = await mcpPost(rpc(1, "tools/list", {}), HTTP_TOKEN);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result?.tools).toBeDefined();
    expect(body.result.tools.length).toBeGreaterThan(190);
    expect(body.result.tools.map((t: { name: string }) => t.name)).toContain("meta_list_pages");
  });

  it("runs a tool call and redacts secrets from the response", async () => {
    vi.spyOn(client, "get").mockResolvedValue({
      data: [
        {
          id: "page_1",
          name: `Leaked token ${USER_TOKEN} inside`,
          access_token: "PAGE_TOKEN_secret_value",
        },
      ],
    } as never);

    const res = await mcpPost(
      rpc(2, "tools/call", { name: "meta_list_pages", arguments: { response_format: "json" } }),
      HTTP_TOKEN
    );
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(USER_TOKEN);
    expect(raw).not.toContain("PAGE_TOKEN_secret_value");
    expect(raw).toContain("[REDACTED]");
    vi.restoreAllMocks();
  });
});
