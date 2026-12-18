import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAdsTools } from "../tools/ads.js";
import { registerInsightsTools } from "../tools/insights.js";
import { registerInstagramTools } from "../tools/instagram.js";
import { MetaApiClient } from "../services/api.js";

type RegisteredTool = {
  name: string;
  config: { inputSchema: { parse(v: unknown): any; safeParse(v: unknown): any } };
  callback: (args: Record<string, unknown>) => Promise<any>;
};

function setup(register: (server: McpServer, client: MetaApiClient) => void) {
  const registrations: RegisteredTool[] = [];
  const server = {
    registerTool(name: string, config: unknown, callback: RegisteredTool["callback"]) {
      registrations.push({ name, config: config as RegisteredTool["config"], callback });
    },
  } as unknown as McpServer;
  const client = {
    get: vi.fn(),
    getWithToken: vi.fn(),
    post: vi.fn(),
    requirePageToken: vi.fn().mockReturnValue("page-token"),
    requireUserToken: vi.fn(),
    cachePageToken: vi.fn(),
    getPageToken: vi.fn(),
  } as unknown as MetaApiClient;
  register(server, client);
  const tool = (name: string) => {
    const found = registrations.find((r) => r.name === name);
    if (!found) throw new Error(`${name} was not registered`);
    return { ...found, client };
  };
  return { tool, registrations };
}

const ads = () => setup(registerAdsTools);

describe("ads insights breakdown schema", () => {
  it("rejects removed placement breakdown and accepts platform_position", () => {
    const { registrations } = setup(registerInsightsTools);
    const config = registrations.find((r) => r.name === "meta_get_account_insights")!.config;

    expect(config.inputSchema.safeParse({
      ad_account_id: "act_123",
      breakdowns: ["placement"],
      response_format: "json",
    }).success).toBe(false);

    expect(config.inputSchema.safeParse({
      ad_account_id: "act_123",
      breakdowns: ["platform_position"],
      response_format: "json",
    }).success).toBe(true);
  });
});

describe("meta_get_delivery_estimate", () => {
  it("requests only current delivery estimate fields", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_get_delivery_estimate");
    vi.mocked(client.get).mockResolvedValue({ data: [] });

    await callback({ adset_id: "adset-1", response_format: "json" });

    const params = vi.mocked(client.get).mock.calls[0][1] as Record<string, unknown>;
    expect(String(params.fields).split(",")).toEqual([
      "estimate_mau_lower_bound",
      "estimate_mau_upper_bound",
      "estimate_ready",
    ]);
  });
});

describe("meta_list_ad_videos", () => {
  const videoPage = {
    data: [
      {
        id: "video-1",
        title: "Demo",
        thumbnails: {
          data: [
            { uri: "fallback", is_preferred: false },
            { uri: "preferred", is_preferred: true },
            { uri: "extra", is_preferred: false },
          ],
        },
      },
    ],
  };

  it("omits ad video thumbnails when thumbnails_limit is zero", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_list_ad_videos");
    vi.mocked(client.get).mockResolvedValue(videoPage);

    await callback({ ad_account_id: "act_1", limit: 20, thumbnails_limit: 0, response_format: "json" });

    const params = vi.mocked(client.get).mock.calls[0][1] as Record<string, unknown>;
    expect(String(params.fields)).not.toContain("thumbnails");
  });

  it("requests and keeps only the preferred thumbnail by default", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_list_ad_videos");
    vi.mocked(client.get).mockResolvedValue(videoPage);

    const result = await callback({ ad_account_id: "act_1", limit: 20, thumbnails_limit: 1, response_format: "json" });

    const params = vi.mocked(client.get).mock.calls[0][1] as Record<string, unknown>;
    expect(String(params.fields)).toContain("thumbnails.limit(1)");
    const payload = JSON.parse(result.content[0].text);
    expect(payload.data[0].thumbnails.data).toEqual([{ uri: "preferred", is_preferred: true }]);
  });
});

describe("meta_list_ad_labels", () => {
  it("filters placement_asset system labels by default and keeps the paging envelope", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_list_ad_labels");
    vi.mocked(client.get).mockResolvedValue({
      data: [
        { id: "label-1", name: "placement_asset_feed" },
        { id: "label-2", name: "Sale" },
      ],
      paging: { cursors: { after: "next" } },
    });

    const result = await callback({
      ad_account_id: "act_1",
      limit: 25,
      include_system_labels: false,
      response_format: "json",
    });

    const params = vi.mocked(client.get).mock.calls[0][1] as Record<string, unknown>;
    expect(params).toMatchObject({ limit: 25 });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.data).toEqual([{ id: "label-2", name: "Sale" }]);
    expect(payload.paging).toMatchObject({ cursors: { after: "next" } });
  });

  it("keeps system labels when include_system_labels is set", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_list_ad_labels");
    vi.mocked(client.get).mockResolvedValue({
      data: [
        { id: "label-1", name: "placement_asset_feed" },
        { id: "label-2", name: "Sale" },
      ],
    });

    const result = await callback({
      ad_account_id: "act_1",
      limit: 25,
      include_system_labels: true,
      response_format: "json",
    });

    const payload = JSON.parse(result.content[0].text);
    expect(payload.data).toHaveLength(2);
  });
});

describe("meta_list_custom_conversions", () => {
  it("parses custom conversion rule JSON strings in JSON output", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_list_custom_conversions");
    vi.mocked(client.get).mockResolvedValue({
      data: [{ id: "cc-1", name: "Thank You", rule: '{"url":{"i_contains":"thank-you"}}' }],
    });

    const result = await callback({ ad_account_id: "act_1", response_format: "json" });

    const payload = JSON.parse(result.content[0].text);
    expect(payload.data[0].rule).toEqual({ url: { i_contains: "thank-you" } });
  });
});

describe("meta_browse_targeting_categories", () => {
  it("passes limit and after through to the search request", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_browse_targeting_categories");
    vi.mocked(client.get).mockResolvedValue({ data: [] });

    await callback({
      type: "adTargetingCategory",
      class: "interests",
      limit: 7,
      after: "cursor-1",
      response_format: "json",
    });

    expect(vi.mocked(client.get).mock.calls[0][1]).toMatchObject({ type: "adTargetingCategory", class: "interests", limit: 7, after: "cursor-1" });
  });

  it("locally paginates targeting categories when Graph ignores limit", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_browse_targeting_categories");
    vi.mocked(client.get).mockResolvedValue({
      data: [
        { id: "cat-1", name: "One" },
        { id: "cat-2", name: "Two" },
        { id: "cat-3", name: "Three" },
      ],
    });

    const result = await callback({ type: "adTargetingCategory", limit: 2, response_format: "json" });

    const payload = JSON.parse(result.content[0].text);
    expect(payload.data).toEqual([{ id: "cat-1", name: "One" }, { id: "cat-2", name: "Two" }]);
    expect(payload.paging?.cursors?.after).toBe("local-targeting-offset:2");
  });

  it("uses local targeting cursors without sending them to Graph", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_browse_targeting_categories");
    vi.mocked(client.get).mockResolvedValue({
      data: [
        { id: "cat-1", name: "One" },
        { id: "cat-2", name: "Two" },
        { id: "cat-3", name: "Three" },
      ],
    });

    const result = await callback({
      type: "adTargetingCategory",
      limit: 2,
      after: "local-targeting-offset:2",
      response_format: "json",
    });

    expect(vi.mocked(client.get).mock.calls[0][1]).not.toMatchObject({ after: "local-targeting-offset:2" });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.data).toEqual([{ id: "cat-3", name: "Three" }]);
  });
});

describe("meta_get_ad_studies / meta_list_ad_studies", () => {
  it("registers the alias and both tools return the same data", async () => {
    const { tool, registrations } = ads();
    expect(registrations.some((r) => r.name === "meta_get_ad_studies")).toBe(true);
    expect(registrations.some((r) => r.name === "meta_list_ad_studies")).toBe(true);

    vi.mocked(tool("meta_get_ad_studies").client.get).mockResolvedValue({ data: [] });
    const getResult = await tool("meta_get_ad_studies").callback({ ad_account_id: "act_1", limit: 10, response_format: "json" });
    const listResult = await tool("meta_list_ad_studies").callback({ ad_account_id: "act_1", limit: 10, response_format: "json" });

    expect(JSON.parse(getResult.content[0].text)).toEqual({ data: [] });
    expect(JSON.parse(listResult.content[0].text)).toEqual({ data: [] });
  });
});

describe("meta_get_pixel_stats", () => {
  it("passes aggregation_window and slices top_n rows", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_get_pixel_stats");
    vi.mocked(client.get).mockResolvedValue({
      data: [
        { timestamp: "2026-01-01", count: 5, event: "Purchase" },
        { timestamp: "2026-01-02", count: 3, event: "Lead" },
      ],
    });

    const result = await callback({
      pixel_id: "px-1",
      aggregation: "event",
      aggregation_window: "day",
      top_n: 1,
      response_format: "json",
    });

    expect(vi.mocked(client.get).mock.calls[0][1]).toMatchObject({ aggregation: "event", aggregation_window: "day" });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.data).toHaveLength(1);
    expect(payload.data[0].event).toBe("Purchase");
  });
});

describe("JSON data envelopes", () => {
  it("wraps empty meta_list_ad_accounts JSON output in a data envelope", async () => {
    const { tool } = ads();
    const { callback, client } = tool("meta_list_ad_accounts");
    vi.mocked(client.get).mockResolvedValue({ data: [], paging: { cursors: { after: "next" } } });

    const result = await callback({ response_format: "json" });

    expect(JSON.parse(result.content[0].text)).toMatchObject({ data: [], paging: { cursors: { after: "next" } } });
  });

  it("wraps meta_list_instagram_accounts JSON output in a data envelope", async () => {
    const { tool } = setup(registerInstagramTools);
    const { callback, client } = tool("meta_list_instagram_accounts");
    vi.mocked(client.get).mockResolvedValue({
      data: [
        {
          id: "page-1",
          name: "Main Page",
          access_token: "page-secret-token",
          instagram_business_account: { id: "ig-1", username: "main", followers_count: 10 },
        },
      ],
    });

    const result = await callback({ response_format: "json" });
    const payload = JSON.parse(result.content[0].text);

    expect(payload.data).toEqual([
      { id: "ig-1", username: "main", followers_count: 10, page_name: "Main Page", page_id: "page-1" },
    ]);
    expect(client.cachePageToken).toHaveBeenCalledWith("page-1", "page-secret-token");
    expect(result.content[0].text).not.toContain("page-secret-token");
  });
});
