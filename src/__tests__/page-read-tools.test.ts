import { describe, expect, it, vi } from "vitest";
import { AxiosError } from "axios";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerPageTools } from "../tools/pages.js";
import { MetaApiClient } from "../services/api.js";

type RegisteredTool = {
  name: string;
  callback: (args: Record<string, unknown>) => Promise<any>;
};

function setup(client: Record<string, unknown>) {
  const registrations: RegisteredTool[] = [];
  const server = {
    registerTool(name: string, _config: unknown, callback: RegisteredTool["callback"]) {
      registrations.push({ name, callback });
    },
  } as unknown as McpServer;
  registerPageTools(server, client as unknown as MetaApiClient);
  const tool = (name: string) => {
    const found = registrations.find((r) => r.name === name);
    if (!found) throw new Error(`${name} was not registered`);
    return found.callback;
  };
  return { tool };
}

function baseClient(overrides: Record<string, unknown> = {}) {
  return {
    requirePageToken: vi.fn().mockReturnValue("page-token"),
    getPageToken: vi.fn().mockReturnValue("page-token"),
    getWithToken: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    ...overrides,
  };
}

describe("meta_get_promotable_posts", () => {
  it("reads the Page feed and keeps only explicitly eligible posts", async () => {
    const client = baseClient({
      getWithToken: vi.fn().mockResolvedValue({
        data: [
          { id: "p1_1", message: "eligible", is_eligible_for_promotion: true, created_time: "2026-01-01T00:00:00+0000" },
          { id: "p1_2", message: "not eligible", is_eligible_for_promotion: false, created_time: "2026-01-02T00:00:00+0000" },
          { id: "p1_3", message: "unknown", created_time: "2026-01-03T00:00:00+0000" },
        ],
        paging: { cursors: { after: "cursor-1" } },
      }),
    });
    const { tool } = setup(client);

    const result = await tool("meta_get_promotable_posts")({
      page_id: "p1",
      limit: 20,
      response_format: "json",
    });

    expect(client.getWithToken).toHaveBeenCalledWith(
      "/p1/feed",
      "page-token",
      expect.objectContaining({ fields: expect.stringContaining("is_eligible_for_promotion"), limit: 20 })
    );
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.data.map((p: { id: string }) => p.id)).toEqual(["p1_1"]);
  });
});

describe("meta_get_post_reactions", () => {
  const postId = "123456_7890123";

  it("uses the cached Page token for Page-owned post IDs", async () => {
    const client = baseClient({
      getWithToken: vi.fn().mockResolvedValue({ summary: { total_count: 7 } }),
    });
    const { tool } = setup(client);

    const result = await tool("meta_get_post_reactions")({ post_id: postId, response_format: "json" });

    expect(client.getPageToken).toHaveBeenCalledWith("123456");
    expect(client.getWithToken).toHaveBeenCalledTimes(6);
    for (const call of client.getWithToken.mock.calls) {
      expect(call[0]).toBe(`/${postId}/reactions`);
      expect(call[1]).toBe("page-token");
      expect(call[2]).toEqual({ type: expect.any(String), summary: "total_count", limit: 0 });
    }
    expect(client.get).not.toHaveBeenCalled();
    expect(JSON.parse(result.content[0].text)).toEqual({
      LIKE: 7, LOVE: 7, HAHA: 7, WOW: 7, SAD: 7, ANGRY: 7,
    });
  });

  it("falls back to the user token when no Page token is cached", async () => {
    const client = baseClient({
      getPageToken: vi.fn().mockReturnValue(undefined),
      get: vi.fn().mockResolvedValue({ summary: { total_count: 3 } }),
    });
    const { tool } = setup(client);

    await tool("meta_get_post_reactions")({ post_id: postId, response_format: "json" });

    expect(client.getWithToken).not.toHaveBeenCalled();
    expect(client.get).toHaveBeenCalledTimes(6);
    expect(client.get.mock.calls[0][0]).toBe(`/${postId}/reactions`);
    expect(client.get.mock.calls[0][1]).toEqual({ type: "LIKE", summary: "total_count", limit: 0 });
  });

  it("uses the user token for non-Page post IDs", async () => {
    const client = baseClient({
      get: vi.fn().mockResolvedValue({ summary: { total_count: 1 } }),
    });
    const { tool } = setup(client);

    await tool("meta_get_post_reactions")({ post_id: "object_999", response_format: "json" });

    expect(client.getPageToken).not.toHaveBeenCalled();
    expect(client.get).toHaveBeenCalledTimes(6);
  });
});

describe("meta_get_page_videos", () => {
  it("omits thumbnails by default and adds them when include_thumbnails is set", async () => {
    const client = baseClient({
      getWithToken: vi.fn().mockResolvedValue({ data: [] }),
    });
    const { tool } = setup(client);

    await tool("meta_get_page_videos")({ page_id: "p1", limit: 20, response_format: "json" });
    const defaultFields = String(client.getWithToken.mock.calls[0][2].fields);
    expect(defaultFields).not.toContain("thumbnails");

    await tool("meta_get_page_videos")({ page_id: "p1", limit: 20, include_thumbnails: true, response_format: "json" });
    const thumbFields = String(client.getWithToken.mock.calls[1][2].fields);
    expect(thumbFields).toContain("thumbnails");
    expect(thumbFields).toContain("permalink_url");
  });
});

describe("meta_get_page_automated_responses", () => {
  const profile = {
    data: [
      {
        greeting: [{ locale: "default", text: "Hello there" }],
        ice_breakers: [{ locale: "default", call_to_actions: [{ question: "Hours?", payload: "HOURS" }] }],
        get_started: { payload: "GET_STARTED" },
        persistent_menu: [
          { locale: "default", composer_input_disabled: false, call_to_actions: [{ type: "postback", title: "Help", payload: "CARE" }] },
        ],
        whitelisted_domains: ["https://example.com"],
        account_linking_url: "https://example.com/link",
        commands: [{ locale: "default", commands: [{ name: "hours", description: "Show hours" }] }],
      },
    ],
  };

  it("requests the full Messenger Profile field set via the Page token on /me", async () => {
    const client = baseClient({ getWithToken: vi.fn().mockResolvedValue(profile) });
    const { tool } = setup(client);

    await tool("meta_get_page_automated_responses")({ page_id: "p1", response_format: "json" });

    expect(client.requirePageToken).toHaveBeenCalledWith("p1");
    expect(client.getWithToken).toHaveBeenCalledWith(
      "/me/messenger_profile",
      "page-token",
      { fields: "greeting,ice_breakers,get_started,persistent_menu,whitelisted_domains,account_linking_url,commands" }
    );
  });

  it("renders markdown sections for every configured Messenger Profile setting", async () => {
    const client = baseClient({ getWithToken: vi.fn().mockResolvedValue(profile) });
    const { tool } = setup(client);

    const result = await tool("meta_get_page_automated_responses")({ page_id: "p1", response_format: "markdown" });
    const text = result.content[0].text;

    expect(text).toContain("## Get Started:");
    expect(text).toContain("GET_STARTED");
    expect(text).toContain("## Greeting:");
    expect(text).toContain("Hello there");
    expect(text).toContain("## Ice Breakers:");
    expect(text).toContain("Hours?");
    expect(text).toContain("## Persistent Menu:");
    expect(text).toContain("Help");
    expect(text).toContain("## Commands:");
    expect(text).toContain("hours");
    expect(text).toContain("## Whitelisted Domains:");
    expect(text).toContain("https://example.com");
    expect(text).toContain("## Account Linking:");
  });

  it("returns the raw JSON envelope when JSON is requested", async () => {
    const client = baseClient({ getWithToken: vi.fn().mockResolvedValue(profile) });
    const { tool } = setup(client);

    const result = await tool("meta_get_page_automated_responses")({ page_id: "p1", response_format: "json" });
    expect(JSON.parse(result.content[0].text)).toEqual(profile);
  });
});

describe("meta_get_page_insights legacy-metric guidance", () => {
  it("appends metrics guidance when Meta rejects a retired metric name", async () => {
    const error = new AxiosError("Request failed", "ERR_BAD_RESPONSE", undefined, undefined, {
      data: { error: { code: 100, message: "(#100) The value must be a valid insights metric" } },
      status: 400,
      statusText: "Bad Request",
      headers: {},
      config: {} as never,
    });
    const client = baseClient({ getWithToken: vi.fn().mockRejectedValue(error) });
    const { tool } = setup(client);

    const result = await tool("meta_get_page_insights")({
      page_id: "p1",
      metrics: ["page_impressions"],
      period: "day",
      response_format: "json",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("valid insights metric");
    expect(result.content[0].text).toContain("`metrics` parameter");
    expect(result.content[0].text).toContain("Omit `metrics` to use the current defaults");
  });
});
