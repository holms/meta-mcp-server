import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import axios, { AxiosError } from "axios";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MetaApiClient } from "../services/api.js";
import { registerAdsTools } from "../tools/ads.js";
import { registerPageTools } from "../tools/pages.js";
import { registerInstagramTools } from "../tools/instagram.js";
import { registerUtilityTools } from "../tools/utility.js";
import { registerChartTools } from "../tools/charts.js";
import { registerExperimentTools } from "../tools/experiments.js";
import { registerPermissionTools } from "../tools/permissions.js";
import { registerCommerceTools } from "../tools/commerce.js";

describe("remaining documented contracts", () => {
  const tools = new Map<string, any>();
  const get = vi.fn(); const post = vi.fn(); const getWithToken = vi.fn(); const cachePageToken = vi.fn();
  beforeEach(() => {
    tools.clear(); get.mockReset().mockResolvedValue({ data: [] }); post.mockReset().mockResolvedValue({ id: "created" }); getWithToken.mockReset(); cachePageToken.mockReset();
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    const client = { get, post, getWithToken, cachePageToken, requirePageToken: () => "page-token" } as unknown as MetaApiClient;
    registerAdsTools(server, client); registerPageTools(server, client); registerInstagramTools(server, client); registerUtilityTools(server, client); registerChartTools(server);
  });
  const call = (name: string, args: any) => { const t = tools.get(name); return t.run(t.config.inputSchema.parse(args)); };
  it("passes bid strategy through campaign creation and updates", async () => {
    await call("meta_create_campaign", {
      ad_account_id: "act_1",
      name: "Campaign",
      objective: "OUTCOME_TRAFFIC",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    });
    expect(post).toHaveBeenLastCalledWith("/act_1/campaigns", expect.objectContaining({
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    }));

    await call("meta_update_campaign", {
      campaign_id: "c",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    });
    expect(post).toHaveBeenLastCalledWith("/c", expect.objectContaining({
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    }));
  });
  it("passes bid, promoted object, and DSA fields through ad set creation", async () => {
    await call("meta_create_adset", {
      ad_account_id: "act_1",
      campaign_id: "c",
      name: "Ad set",
      billing_event: "IMPRESSIONS",
      optimization_goal: "LANDING_PAGE_VIEWS",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      promoted_object: { page_id: "p", smart_pse_enabled: false },
      dsa_beneficiary: "Beneficiary",
      dsa_payor: "Payor",
      targeting: { geo_locations: { countries: ["LT"] } },
    });
    expect(post).toHaveBeenLastCalledWith("/act_1/adsets", expect.objectContaining({
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      promoted_object: { page_id: "p", smart_pse_enabled: false },
      dsa_beneficiary: "Beneficiary",
      dsa_payor: "Payor",
    }));
  });
  it("passes bid and DSA fields through ad set updates", async () => {
    await call("meta_update_adset", {
      adset_id: "a",
      bid_strategy: "LOWEST_COST_WITH_BID_CAP",
      bid_amount: 500,
      dsa_beneficiary: "Beneficiary",
      dsa_payor: "Payor",
    });
    expect(post).toHaveBeenLastCalledWith("/a", expect.objectContaining({
      bid_strategy: "LOWEST_COST_WITH_BID_CAP",
      bid_amount: 500,
      dsa_beneficiary: "Beneficiary",
      dsa_payor: "Payor",
    }));
  });
  it("requests ad delivery configuration fields", async () => {
    await call("meta_get_campaign", { campaign_id: "c", response_format: "json" });
    expect(get.mock.calls[0][1].fields.split(",")).toContain("bid_strategy");

    await call("meta_get_adset", { adset_id: "a", response_format: "json" });
    const fields = get.mock.calls[1][1].fields.split(",");
    for (const field of ["bid_strategy", "promoted_object", "destination_type", "dsa_beneficiary", "dsa_payor"]) {
      expect(fields).toContain(field);
    }
  });
  it("requests supported saved audience bounds and renders them", async () => {
    get.mockResolvedValue({ data: [{ id: "a", name: "Audience", approximate_count_lower_bound: 0, approximate_count_upper_bound: 20 }] });
    const result = await call("meta_list_saved_audiences", { ad_account_id: "act_1" });
    expect(get.mock.calls[0][1].fields.split(",")).not.toContain("approximate_count");
    expect(get.mock.calls[0][1].fields).toContain("approximate_count_lower_bound");
    expect(result.content[0].text).toContain("0–20");
  });
  it.each(["device_os", "device_type", "browser_type", "event_processing_results"])("accepts documented Pixel aggregation %s", async aggregation => {
    await call("meta_get_pixel_stats", { pixel_id: "p", aggregation });
    expect(get).toHaveBeenCalledWith("/p/stats", { aggregation });
  });
  it("rejects the unsupported Pixel device aggregation", () => {
    expect(() => tools.get("meta_get_pixel_stats").config.inputSchema.parse({ pixel_id: "p", aggregation: "device" })).toThrow();
  });
  it.each(["top_media", "recent_media"])("restricts hashtag %s fields without changing lookup", async edge => {
    get.mockResolvedValueOnce({ data: [{ id: "h" }] }).mockResolvedValueOnce({ data: [] });
    await call("meta_search_instagram_hashtag", { ig_account_id: "ig", hashtag: "test", edge });
    expect(get.mock.calls[0]).toEqual(["/ig_hashtag_search", { user_id: "ig", q: "test", fields: "id,name" }]);
    expect(get.mock.calls[1][1].fields).not.toContain("media_product_type");
    expect(get.mock.calls[1][1].fields).not.toContain("thumbnail_url");
  });
  it("does not request unsupported parent fields for carousel children", async () => {
    await call("meta_get_instagram_media_children", { media_id: "m" });
    const fields = get.mock.calls[0][1].fields.split(",");
    for (const name of ["caption", "like_count", "comments_count"]) expect(fields).not.toContain(name);
    expect(fields).toContain("media_url");
    expect(fields).toContain("permalink");
  });
  it("reads Messenger profile envelope and renders greeting and nested ice breakers", async () => {
    getWithToken.mockResolvedValue({ data: [{ greeting: [{ locale: "default", text: "Hello" }], ice_breakers: [{ locale: "default", call_to_actions: [{ question: "Hours?", payload: "HOURS" }] }] }] });
    const result = await call("meta_get_page_automated_responses", { page_id: "p" });
    expect(getWithToken).toHaveBeenCalledWith("/me/messenger_profile", "page-token", { fields: "greeting,ice_breakers,get_started,persistent_menu,whitelisted_domains,account_linking_url,commands" });
    expect(result.content[0].text).toContain("Hello");
    expect(result.content[0].text).toContain("Hours?");
    expect(result.content[0].text).not.toContain("undefined");
  });
  it("filters promotion eligibility from the documented feed and preserves paging", async () => {
    getWithToken.mockResolvedValue({ data: [{ id: "yes", is_eligible_for_promotion: true }, { id: "no", is_eligible_for_promotion: false }, { id: "unknown" }], paging: { cursors: { after: "next" }, next: "url" } });
    const result = await call("meta_get_promotable_posts", { page_id: "p", response_format: "json" });
    expect(getWithToken.mock.calls[0][0]).toBe("/p/feed");
    expect(getWithToken.mock.calls[0][2]).not.toHaveProperty("is_eligible_for_promotion");
    expect(JSON.parse(result.content[0].text)).toEqual({ data: [{ id: "yes", is_eligible_for_promotion: true }], paging: { cursors: { after: "next" }, next: "url" } });
  });
  it("does not advertise retired Places search", () => { expect(tools.has("meta_search_places")).toBe(false); });
  it("caches page access tokens without returning them in JSON output", async () => {
    get.mockResolvedValueOnce({ data: [{ id: "p", name: "Page", access_token: "page-secret" }] }).mockResolvedValueOnce({ id: "p", name: "Page", access_token: "page-secret" });
    for (const [name, args] of [["meta_list_pages", {}], ["meta_get_page", { page_id: "p" }]] as const) {
      const result = await call(name, { ...args, response_format: "json" });
      expect(result.content[0].text).toContain('"id": "p"');
      expect(result.content[0].text).not.toContain("page-secret");
    }
    expect(cachePageToken).toHaveBeenCalledWith("p", "page-secret");
  });
  it.each(["meta_generate_chart", "meta_generate_comparison_chart"])("%s refuses a non-PNG output path before fetching", async name => {
    const fetch = vi.spyOn(axios, "get");
    const args = name === "meta_generate_chart"
      ? { title: "t", labels: ["a"], datasets: [{ label: "x", data: [1] }] }
      : { title: "t", metrics: ["a"], group_a: { label: "A", values: [1] }, group_b: { label: "B", values: [2] } };
    const result = await call(name, { ...args, output_path: "/tmp/not-a-chart.txt" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(".png");
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
  describe("meta_get_ad_account_activity filters", () => {
    const entries = [
      { event_type: "adset_budget_update", event_time: "2026-01-10T10:00:00Z", actor_id: "u1", actor_name: "Roman", object_id: "as1", object_name: "Ad set one", application_name: "Ads Manager", extra_data: JSON.stringify({ new_value: "5000", old_value: "3000" }) },
      { event_type: "campaign_created", event_time: "2026-01-09T10:00:00Z", actor_id: "u2", actor_name: "Meta", object_id: "c1", object_name: "Campaign one" },
      { event_type: "adset_run_status_update", event_time: "2026-01-08T10:00:00Z", actor_id: "u1", actor_name: "Roman", object_id: "as2", object_name: "Ad set two" },
    ];
    const paged = { data: entries, paging: { cursors: {} } };

    it("returns translated labels and parsed change details", async () => {
      get.mockResolvedValueOnce(paged);
      const res = await call("meta_get_ad_account_activity", { ad_account_id: "act_1" });
      const text = res.content[0].text;
      expect(text).toContain("Ad set budget changed");
      expect(text).toContain("Campaign created");
      expect(text).toContain("new: 5000");
      expect(text).toContain("was: 3000");
      expect(text).toContain("via Ads Manager");
    });

    it("filters by object_id client-side", async () => {
      get.mockResolvedValueOnce(paged);
      const res = await call("meta_get_ad_account_activity", { ad_account_id: "act_1", object_id: "as1" });
      const text = res.content[0].text;
      expect(text).toContain("Ad set one");
      expect(text).not.toContain("Campaign one");
      expect(text).not.toContain("Ad set two");
    });

    it("filters by event_category=budget", async () => {
      get.mockResolvedValueOnce(paged);
      const res = await call("meta_get_ad_account_activity", { ad_account_id: "act_1", event_category: "budget" });
      const text = res.content[0].text;
      expect(text).toContain("Ad set budget changed");
      expect(text).not.toContain("Campaign created");
      expect(text).not.toContain("status changed");
    });

    it("filters by user_id", async () => {
      get.mockResolvedValueOnce(paged);
      const res = await call("meta_get_ad_account_activity", { ad_account_id: "act_1", user_id: "u2" });
      const text = res.content[0].text;
      expect(text).toContain("Campaign created");
      expect(text).not.toContain("Ad set budget changed");
    });

    it("reports empty result when filters match nothing", async () => {
      get.mockResolvedValueOnce(paged);
      const res = await call("meta_get_ad_account_activity", { ad_account_id: "act_1", object_id: "nope" });
      expect(res.content[0].text).toContain("No activity found");
    });

    it("keeps filtering across pages until limit matches", async () => {
      // page 1: no matches for object as9; page 2: one match
      get.mockResolvedValueOnce({ data: entries, paging: { cursors: { after: "cur1" } } });
      get.mockResolvedValueOnce({
        data: [{ event_type: "ad_updated", event_time: "2026-01-07T10:00:00Z", actor_id: "u1", object_id: "as9", object_name: "Target ad" }],
        paging: { cursors: {} },
      });
      const res = await call("meta_get_ad_account_activity", { ad_account_id: "act_1", object_id: "as9" });
      expect(res.content[0].text).toContain("Target ad");
      expect(get).toHaveBeenCalledTimes(2);
      expect(get).toHaveBeenLastCalledWith("/act_1/activities", expect.objectContaining({ after: "cur1" }));
    });

    it("returns structured JSON entries with event_label when response_format=json", async () => {
      get.mockResolvedValueOnce(paged);
      const res = await call("meta_get_ad_account_activity", { ad_account_id: "act_1", response_format: "json" });
      const parsed = JSON.parse(res.content[0].text);
      expect(parsed[0].event_label).toBe("Ad set budget changed");
      expect(parsed[0].extra_parsed.new_value).toBe("5000");
    });
  });

});

function tokenError(code = 190, error_subcode = 2069032) {
  return new AxiosError("expired", undefined, undefined, undefined, { data: { error: { code, error_subcode } }, status: 400, statusText: "Bad Request", headers: {}, config: {} as any });
}
describe("bounded page-token refresh", () => {
  afterEach(() => vi.restoreAllMocks());
  it("refreshes the matching Page then retries a GET once", async () => {
    const client = new MetaApiClient("user"); client.cachePageToken("page1", "stale");
    const get = vi.spyOn(axios, "get").mockRejectedValueOnce(tokenError()).mockResolvedValueOnce({ data: { data: [{ id: "page1", access_token: "fresh" }] } }).mockResolvedValueOnce({ data: { ok: true } });
    expect(await client.getWithToken("/post/reactions", "stale", { limit: 5 })).toEqual({ ok: true });
    expect(get.mock.calls[1][0]).toMatch(/\/me\/accounts$/);
    expect(get.mock.calls[2][1]?.params).toMatchObject({ access_token: "fresh", limit: 5 });
    expect(client.getPageToken("page1")).toBe("fresh");
  });
  it.each([[190, 1], [10, 2069032]])("does not retry unrelated error %s/%s", async (code, subcode) => {
    const client = new MetaApiClient("user"); client.cachePageToken("p", "stale");
    const error = tokenError(code, subcode); const get = vi.spyOn(axios, "get").mockRejectedValue(error);
    await expect(client.getWithToken("/p/feed", "stale")).rejects.toBe(error); expect(get).toHaveBeenCalledTimes(1);
  });
  it("never retries twice when a refreshed token still fails", async () => {
    const client = new MetaApiClient("user"); client.cachePageToken("p", "stale");
    const error = tokenError(); const get = vi.spyOn(axios, "get").mockRejectedValueOnce(error).mockResolvedValueOnce({ data: { data: [{ id: "p", access_token: "fresh" }] } }).mockRejectedValueOnce(error);
    await expect(client.getWithToken("/p/feed", "stale")).rejects.toBe(error); expect(get).toHaveBeenCalledTimes(3);
  });
  it("does not refresh tokens with no unique cached Page owner", async () => {
    const client = new MetaApiClient("user"); client.cachePageToken("p1", "same"); client.cachePageToken("p2", "same");
    const error = tokenError(); const get = vi.spyOn(axios, "get").mockRejectedValue(error);
    await expect(client.getWithToken("/post/reactions", "same")).rejects.toBe(error); expect(get).toHaveBeenCalledTimes(1);
  });
  it("uses account cursors without following arbitrary next URLs", async () => {
    const client = new MetaApiClient("user"); client.cachePageToken("p", "stale");
    const get = vi.spyOn(axios, "get").mockRejectedValueOnce(tokenError())
      .mockResolvedValueOnce({ data: { data: [], paging: { next: "https://untrusted.invalid", cursors: { after: "next" } } } })
      .mockResolvedValueOnce({ data: { data: [{ id: "p", access_token: "fresh" }] } })
      .mockResolvedValueOnce({ data: { ok: true } });
    await client.getWithToken("/p/feed", "stale");
    expect(get.mock.calls[2][0]).toMatch(/graph.facebook.com.*\/me\/accounts$/);
    expect(get.mock.calls[2][1]?.params.after).toBe("next");
  });
  it("surfaces missing grants without replacing the cache or retrying the Page", async () => {
    const client = new MetaApiClient("user"); client.cachePageToken("p", "stale");
    const get = vi.spyOn(axios, "get").mockRejectedValueOnce(tokenError()).mockResolvedValueOnce({ data: { data: [] } });
    await expect(client.getWithToken("/p/feed", "stale")).rejects.toThrow("Could not refresh access");
    expect(client.getPageToken("p")).toBe("stale"); expect(get).toHaveBeenCalledTimes(2);
  });
  it("coalesces concurrent refreshes for the same Page", async () => {
    const client = new MetaApiClient("user"); client.cachePageToken("p", "stale");
    const get = vi.spyOn(axios, "get").mockRejectedValueOnce(tokenError()).mockRejectedValueOnce(tokenError())
      .mockResolvedValueOnce({ data: { data: [{ id: "p", access_token: "fresh" }] } })
      .mockResolvedValue({ data: { ok: true } });
    await Promise.all([client.getWithToken("/p/feed", "stale"), client.getWithToken("/p/posts", "stale")]);
    expect(get.mock.calls.filter(([url]) => String(url).endsWith("/me/accounts"))).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(5);
  });
  it("does not refresh or replay writes", async () => {
    const client = new MetaApiClient("user"); client.cachePageToken("p", "stale");
    const error = tokenError(); const post = vi.spyOn(axios, "post").mockRejectedValue(error); const get = vi.spyOn(axios, "get");
    await expect(client.post("/p/feed", {}, "stale")).rejects.toBe(error); expect(post).toHaveBeenCalledTimes(1); expect(get).not.toHaveBeenCalled();
  });



});

describe("experiment tools", () => {
  const tools = new Map<string, any>();
  const get = vi.fn(); const post = vi.fn(); const del = vi.fn();
  beforeEach(() => {
    tools.clear();
    get.mockReset().mockResolvedValue({ data: [] });
    post.mockReset().mockResolvedValue({ id: "study_1" });
    del.mockReset().mockResolvedValue({ success: true });
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    const client = { get, post, delete: del } as unknown as MetaApiClient;
    registerExperimentTools(server, client);
  });
  const call = (name: string, args: any) => { const t = tools.get(name); return t.run(t.config.inputSchema.parse(args)); };

  it("resolves business from ad account and creates a split test", async () => {
    get.mockResolvedValueOnce({ business: { id: "biz_9" } });
    const res = await call("meta_create_experiment", {
      ad_account_id: "act_1", type: "SPLIT_TEST", name: "Creative A vs B",
      start_time: "2030-01-15", end_time: "2030-01-22",
      cells: [
        { name: "Control", treatment_percentage: 50, adsets: ["as1"] },
        { name: "Variant", treatment_percentage: 50, adsets: ["as2"] },
      ],
    });
    expect(res.content[0].text).toContain("study_1");
    expect(post).toHaveBeenLastCalledWith("/biz_9/ad_studies", expect.objectContaining({
      type: "SPLIT_TEST",
      name: "Creative A vs B",
      start_time: Math.floor(new Date("2030-01-15T00:00:00Z").getTime() / 1000),
      cells: [
        { name: "Control", treatment_percentage: 50, adsets: ["as1"] },
        { name: "Variant", treatment_percentage: 50, adsets: ["as2"] },
      ],
    }));
  });

  it("errors clearly when no business can be resolved", async () => {
    get.mockResolvedValueOnce({});
    const res = await call("meta_create_experiment", {
      ad_account_id: "act_1", type: "LIFT", name: "x",
      start_time: "2030-01-15", end_time: "2030-01-22",
      cells: [{ name: "A", treatment_percentage: 50, adsets: ["as1"] }],
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("business_id");
    expect(post).not.toHaveBeenCalled();
  });

  it("honours explicit business_id without probing the account", async () => {
    await call("meta_create_experiment", {
      ad_account_id: "act_1", business_id: "biz_explicit", type: "LIFT", name: "x",
      start_time: "2030-01-15", end_time: "2030-01-22",
      cells: [{ name: "A", treatment_percentage: 50, adsets: ["as1"] }],
    });
    expect(post).toHaveBeenLastCalledWith("/biz_explicit/ad_studies", expect.anything());
    expect(get).not.toHaveBeenCalled();
  });

  it("lists experiments for an ad account", async () => {
    get.mockResolvedValueOnce({ data: [{ id: "st1", name: "Test A", type: "SPLIT_TEST", start_time: "2030-01-15T00:00:00+0000" }], paging: { cursors: {} } });
    const res = await call("meta_list_experiments", { ad_account_id: "act_1" });
    expect(res.content[0].text).toContain("Test A");
    expect(get).toHaveBeenLastCalledWith("/act_1/ad_studies", expect.objectContaining({ limit: 25 }));
  });

  it("end_now sets end_time to now on update", async () => {
    const before = Math.floor(Date.now() / 1000);
    await call("meta_update_experiment", { study_id: "st1", end_now: true });
    const after = Math.floor(Date.now() / 1000);
    const [, body] = post.mock.calls[0];
    expect(body.end_time).toBeGreaterThanOrEqual(before);
    expect(body.end_time).toBeLessThanOrEqual(after);
  });

  it("rejects update with no fields", async () => {
    const res = await call("meta_update_experiment", { study_id: "st1" });
    expect(res.isError).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it("deletes experiment by id with a results-loss warning", async () => {
    const res = await call("meta_delete_experiment", { study_id: "st1" });
    expect(del).toHaveBeenCalledWith("/st1");
    expect(res.content[0].text).toContain("not preserved");
  });

  it("formats study details with cells and objectives", async () => {
    get.mockResolvedValueOnce({
      id: "st1", name: "Big test", type: "SPLIT_TEST",
      start_time: "2030-01-15T00:00:00+0000", end_time: "2030-01-22T00:00:00+0000",
      cells: [{ id: "c1", name: "Control", treatment_percentage: 50, ad_entities_count: 2 }],
      objectives: [{ type: "CONVERSIONS", is_primary: true }],
    });
    const res = await call("meta_get_experiment", { study_id: "st1" });
    const text = res.content[0].text;
    expect(text).toContain("Big test");
    expect(text).toContain("Control");
    expect(text).toContain("treatment 50%");
    expect(text).toContain("CONVERSIONS (primary)");
  });
});

describe("permission tools", () => {
  const tools = new Map<string, any>();
  const get = vi.fn(); const post = vi.fn(); const del = vi.fn();
  beforeEach(() => {
    tools.clear();
    get.mockReset().mockResolvedValue({ data: [] });
    post.mockReset().mockResolvedValue({ success: true });
    del.mockReset().mockResolvedValue({ success: true });
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    const client = { get, post, delete: del } as unknown as MetaApiClient;
    registerPermissionTools(server, client);
  });
  const call = (name: string, args: any) => { const t = tools.get(name); return t.run(t.config.inputSchema.parse(args)); };





  it("lists users assigned to an ad account with tasks", async () => {
    get.mockResolvedValueOnce({ business: { id: "biz1" } });
    get.mockResolvedValueOnce({ data: [{ id: "u1", name: "Roman", tasks: ["MANAGE", "ADVERTISE"] }], paging: { cursors: {} } });
    const res = await call("meta_list_asset_assigned_users", { asset_id: "act_1" });
    expect(res.content[0].text).toContain("MANAGE, ADVERTISE");
    expect(res.content[0].text).toContain("ad account");
    expect(get).toHaveBeenLastCalledWith("/act_1/assigned_users", expect.objectContaining({ limit: 25, business: "biz1" }));
  });

  it("passes business param for catalog lookups", async () => {
    get.mockResolvedValueOnce({ data: [], paging: { cursors: {} } });
    await call("meta_list_asset_assigned_users", { asset_id: "cat9", business_id: "b1" });
    expect(get).toHaveBeenLastCalledWith("/cat9/assigned_users", expect.objectContaining({ business: "b1" }));
  });

  it("lists assets assigned to a user from both edges", async () => {
    get.mockImplementation((path: string) => {
      if (path.includes("assigned_ad_accounts")) return Promise.resolve({ data: [{ id: "act_1", name: "Main" }] });
      if (path.includes("assigned_product_catalogs")) return Promise.resolve({ data: [{ id: "c1", name: "Shop" }] });
      return Promise.resolve({ data: [] });
    });
    const res = await call("meta_list_user_assigned_assets", { user_id: "u1", business_id: "b1" });
    const text = res.content[0].text;
    expect(text).toContain("Main");
    expect(text).toContain("Shop");
  });

  it("upserts permissions with user and tasks", async () => {
    const res = await call("meta_set_asset_permissions", { asset_id: "act_1", user_id: "u1", tasks: ["MANAGE", "ANALYZE"] });
    expect(post).toHaveBeenLastCalledWith("/act_1/assigned_users", { user: "u1", tasks: ["MANAGE", "ANALYZE"] });
    expect(res.content[0].text).toContain("MANAGE, ANALYZE");
  });

  it("removes permissions via delete with user param", async () => {
    await call("meta_remove_asset_permissions", { asset_id: "c1", user_id: "u1", business_id: "b1" });
    expect(del).toHaveBeenCalledWith("/c1/assigned_users", undefined, expect.objectContaining({ user: "u1", business: "b1" }));
  });

  it("lists whatsapp accounts from owned and shared edges", async () => {
    get.mockImplementation((path: string) => {
      if (path.includes("owned_whatsapp")) return Promise.resolve({ data: [{ id: "w1", name: "WA main" }] });
      return Promise.resolve({ data: [] });
    });
    const res = await call("meta_list_whatsapp_accounts", { business_id: "b1" });
    expect(res.content[0].text).toContain("WA main");
  });
});

describe("catalog event source + batch status tools", () => {
  const tools = new Map<string, any>();
  const get = vi.fn(); const post = vi.fn(); const del = vi.fn();
  beforeEach(() => {
    tools.clear();
    get.mockReset().mockResolvedValue({ data: [] });
    post.mockReset().mockResolvedValue({ success: true });
    del.mockReset().mockResolvedValue({ success: true });
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    const client = { get, post, delete: del } as unknown as MetaApiClient;
    registerCommerceTools(server, client);
  });
  const call = (name: string, args: any) => { const t = tools.get(name); return t.run(t.config.inputSchema.parse(args)); };

  it("connects event sources with the documented payload shape", async () => {
    const res = await call("meta_connect_catalog_event_source", { catalog_id: "cat1", source_ids: ["px1", "px2"] });
    expect(post).toHaveBeenLastCalledWith("/cat1/external_event_sources", { external_event_sources: ["px1", "px2"] });
    expect(res.content[0].text).toContain("px1, px2");
  });

  it("lists event sources", async () => {
    get.mockResolvedValueOnce({ data: [{ id: "px1", name: "Main pixel", source_type: "PIXEL" }] });
    const res = await call("meta_list_catalog_event_sources", { catalog_id: "cat1" });
    expect(res.content[0].text).toContain("Main pixel");
    expect(get).toHaveBeenLastCalledWith("/cat1/external_event_sources", expect.objectContaining({ limit: 100 }));
  });

  it("disconnects event sources via delete with serialized ids", async () => {
    await call("meta_disconnect_catalog_event_source", { catalog_id: "cat1", source_ids: ["px1"] });
    expect(del).toHaveBeenCalledWith("/cat1/external_event_sources", undefined, expect.objectContaining({ external_event_sources: '["px1"]' }));
  });

  it("checks batch request status with handle", async () => {
    get.mockResolvedValueOnce({ data: [{ status: "finished", errors_total_count: 0 }] });
    const res = await call("meta_get_batch_request_status", { catalog_id: "cat1", handle: "h123" });
    expect(get).toHaveBeenLastCalledWith("/cat1/check_batch_request_status", expect.objectContaining({ handle: "h123" }));
    expect(res.content[0].text).toContain("finished");
  });
});
