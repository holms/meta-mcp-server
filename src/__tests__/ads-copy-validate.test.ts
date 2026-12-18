import { describe, expect, it, vi } from "vitest";
import { AxiosError } from "axios";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAdsTools } from "../tools/ads.js";
import { MetaApiClient } from "../services/api.js";

type RegisteredTool = {
  name: string;
  config: { inputSchema: { parse(v: unknown): any; safeParse(v: unknown): any } };
  callback: (args: Record<string, unknown>) => Promise<any>;
};

function setup() {
  const registrations: RegisteredTool[] = [];
  const server = {
    registerTool(name: string, config: unknown, callback: RegisteredTool["callback"]) {
      registrations.push({ name, config: config as RegisteredTool["config"], callback });
    },
  } as unknown as McpServer;
  const client = {
    get: vi.fn(),
    post: vi.fn(),
    getWithToken: vi.fn(),
    requirePageToken: vi.fn().mockReturnValue("page-token"),
    requireUserToken: vi.fn(),
    cachePageToken: vi.fn(),
    getPageToken: vi.fn(),
  } as unknown as MetaApiClient;
  registerAdsTools(server, client);
  const tool = (name: string) => {
    const found = registrations.find((r) => r.name === name);
    if (!found) throw new Error(`${name} was not registered`);
    return {
      ...found,
      client,
      run: (args: Record<string, unknown>) =>
        found.callback(found.config.inputSchema.parse(args)),
    };
  };
  return { tool };
}

function metaError(message: string, code = 100): AxiosError {
  return new AxiosError("Request failed", "ERR_BAD_REQUEST", undefined, undefined, {
    data: { error: { code, message } },
    status: 400,
    statusText: "Bad Request",
    headers: {},
    config: {} as never,
  });
}

describe("meta_copy_campaign", () => {
  it("posts to /{campaign_id}/copies with defaults and full options", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_copy_campaign");
    vi.mocked(client.post).mockResolvedValue({ copied_campaign_id: "camp_new" });

    const minimal = await run({ campaign_id: "camp_1", response_format: "json" });
    expect(client.post).toHaveBeenLastCalledWith("/camp_1/copies", {
      deep_copy: false,
      status_option: "PAUSED",
    });
    expect(JSON.parse(minimal.content[0].text)).toEqual({ copied_campaign_id: "camp_new" });

    await run({
      campaign_id: "camp_1",
      deep_copy: true,
      status_option: "INHERITED_FROM_SOURCE",
      rename_options: { rename_strategy: "DEEP_RENAME", rename_prefix: "Q3 " },
      start_time: "2026-01-01T00:00:00+0000",
      end_time: "2026-02-01T00:00:00+0000",
      response_format: "json",
    });
    expect(client.post).toHaveBeenLastCalledWith("/camp_1/copies", {
      deep_copy: true,
      status_option: "INHERITED_FROM_SOURCE",
      rename_options: { rename_strategy: "DEEP_RENAME", rename_prefix: "Q3 " },
      start_time: "2026-01-01T00:00:00+0000",
      end_time: "2026-02-01T00:00:00+0000",
    });
  });

  it("renders the copied ID and ad_object_ids in markdown", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_copy_campaign");
    vi.mocked(client.post).mockResolvedValue({
      copied_campaign_id: "camp_new",
      ad_object_ids: { adset_1: "adset_new", ad_1: "ad_new" },
    });

    const result = await run({ campaign_id: "camp_1" });
    expect(result.content[0].text).toContain("camp_new");
    expect(result.content[0].text).toContain("camp_1");
    expect(result.content[0].text).toContain("Copied child objects");
    expect(result.content[0].text).toContain("adset_new");
  });

  it("rejects an unknown rename strategy", () => {
    const { tool } = setup();
    const { config } = tool("meta_copy_campaign");
    expect(config.inputSchema.safeParse({
      campaign_id: "c",
      rename_options: { rename_strategy: "RENAME_EVERYTHING" },
    }).success).toBe(false);
  });

  it("adds deep-copy guidance when Meta rejects too many child objects", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_copy_campaign");
    vi.mocked(client.post).mockRejectedValue(metaError(
      "The number of ad objects you are trying to copy at this time is too large. " +
      "The total number of ads, ad sets, and campaigns to copy at once must be fewer than 3."
    ));

    const result = await run({ campaign_id: "camp_1", deep_copy: true });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("fewer than 3");
    expect(result.content[0].text).toContain("deep_copy=false");
  });

  it("does not add deep-copy guidance for other errors", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_copy_campaign");
    vi.mocked(client.post).mockRejectedValue(metaError("Invalid parameter", 100));

    const result = await run({ campaign_id: "camp_1", deep_copy: true });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain("deep_copy=false");
  });
});

describe("meta_copy_adset", () => {
  it("passes the optional target campaign and copy options", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_copy_adset");
    vi.mocked(client.post).mockResolvedValue({ copied_adset_id: "adset_new" });

    await run({
      adset_id: "adset_1",
      campaign_id: "camp_target",
      deep_copy: true,
      status_option: "ACTIVE",
      rename_options: { rename_strategy: "ONLY_TOP_LEVEL_RENAME", rename_suffix: " copy" },
      start_time: "2026-01-01T00:00:00+0000",
      end_time: "2026-03-01T00:00:00+0000",
      response_format: "json",
    });

    expect(client.post).toHaveBeenCalledWith("/adset_1/copies", {
      deep_copy: true,
      status_option: "ACTIVE",
      campaign_id: "camp_target",
      rename_options: { rename_strategy: "ONLY_TOP_LEVEL_RENAME", rename_suffix: " copy" },
      start_time: "2026-01-01T00:00:00+0000",
      end_time: "2026-03-01T00:00:00+0000",
    });
  });

  it("omits campaign_id when not provided", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_copy_adset");
    vi.mocked(client.post).mockResolvedValue({ copied_adset_id: "adset_new" });

    await run({ adset_id: "adset_1" });
    const fields = vi.mocked(client.post).mock.calls[0][1] as Record<string, unknown>;
    expect(fields).not.toHaveProperty("campaign_id");
    expect(fields).toMatchObject({ deep_copy: false, status_option: "PAUSED" });
  });
});

describe("meta_copy_ad", () => {
  it("passes the optional target ad set and never sends deep_copy", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_copy_ad");
    vi.mocked(client.post).mockResolvedValue({ copied_ad_id: "ad_new", id: "ad_new" });

    const result = await run({
      ad_id: "ad_1",
      adset_id: "adset_target",
      status_option: "INHERITED_FROM_SOURCE",
      rename_options: { rename_strategy: "NO_RENAME" },
    });

    expect(client.post).toHaveBeenCalledWith("/ad_1/copies", {
      status_option: "INHERITED_FROM_SOURCE",
      adset_id: "adset_target",
      rename_options: { rename_strategy: "NO_RENAME" },
    });
    expect(result.content[0].text).toContain("ad_new");
  });
});

describe("validate_only on create tools", () => {
  it("meta_create_campaign sends execution_options and reports nothing created", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_create_campaign");
    vi.mocked(client.post).mockResolvedValue({ success: true });

    const result = await run({
      ad_account_id: "act_1",
      name: "Campaign",
      objective: "OUTCOME_TRAFFIC",
      validate_only: true,
    });

    expect(client.post).toHaveBeenCalledWith("/act_1/campaigns", expect.objectContaining({
      execution_options: ["validate_only"],
    }));
    expect(result.content[0].text).toContain("nothing was created");
    expect(result.content[0].text).not.toContain("created successfully");
  });

  it("meta_create_adset sends execution_options and reports nothing created", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_create_adset");
    vi.mocked(client.post).mockResolvedValue({ success: true });

    const result = await run({
      ad_account_id: "act_1",
      campaign_id: "camp_1",
      name: "Ad set",
      billing_event: "IMPRESSIONS",
      optimization_goal: "LINK_CLICKS",
      targeting: { geo_locations: { countries: ["US"] } },
      validate_only: true,
      response_format: "json",
    });

    expect(client.post).toHaveBeenCalledWith("/act_1/adsets", expect.objectContaining({
      execution_options: ["validate_only"],
    }));
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.validated_only).toBe(true);
    expect(parsed.created).toBe(false);
  });

  it("meta_create_ad sends execution_options and reports nothing created", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_create_ad");
    vi.mocked(client.post).mockResolvedValue({ success: true });

    const result = await run({
      ad_account_id: "act_1",
      adset_id: "adset_1",
      name: "Ad",
      creative_id: "creative_1",
      validate_only: true,
    });

    expect(client.post).toHaveBeenCalledWith("/act_1/ads", expect.objectContaining({
      execution_options: ["validate_only"],
    }));
    expect(result.content[0].text).toContain("nothing was created");
  });

  it("omits execution_options when validate_only is not set", async () => {
    const { tool } = setup();
    const { run, client } = tool("meta_create_campaign");
    vi.mocked(client.post).mockResolvedValue({ id: "camp_new" });

    await run({
      ad_account_id: "act_1",
      name: "Campaign",
      objective: "OUTCOME_TRAFFIC",
    });

    const fields = vi.mocked(client.post).mock.calls[0][1] as Record<string, unknown>;
    expect(fields).not.toHaveProperty("execution_options");
  });
});
