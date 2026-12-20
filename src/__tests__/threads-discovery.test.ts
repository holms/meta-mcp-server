import { beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MetaApiClient } from "../services/api.js";
import { registerThreadsTools } from "../tools/threads.js";

describe("threads discovery, trending, and crossreshare contracts", () => {
  const tools = new Map<string, any>();
  const threadsGet = vi.fn();
  const threadsPost = vi.fn();
  const threadsAppGet = vi.fn();

  beforeEach(() => {
    tools.clear();
    threadsGet.mockReset().mockResolvedValue({ data: [], trends: [] });
    threadsPost.mockReset().mockResolvedValue({ id: "created" });
    threadsAppGet.mockReset().mockResolvedValue({ trends: [], data: [] });
    const server = {
      registerTool(name: string, config: any, run: any) {
        tools.set(name, { config, run });
      },
    } as unknown as McpServer;
    const client = { threadsGet, threadsPost, threadsAppGet } as unknown as MetaApiClient;
    registerThreadsTools(server, client);
  });

  const call = (name: string, args: any) => {
    const t = tools.get(name);
    return t.run(t.config.inputSchema.parse(args));
  };

  it("lookup_profile strips @ and hits /profile_lookup", async () => {
    threadsGet.mockResolvedValueOnce({ username: "meta", follower_count: 1000000 });
    await call("threads_lookup_profile", { username: "@meta" });
    expect(threadsGet).toHaveBeenCalledWith(
      "/profile_lookup",
      expect.objectContaining({ username: "meta" })
    );
    expect(threadsGet.mock.calls[0][1].fields).toContain("follower_count");
  });

  it("lookup_profile_posts hits /profile_posts with pagination", async () => {
    threadsGet.mockResolvedValueOnce({ data: [{ id: "1", media_type: "TEXT_POST", text: "hi" }] });
    await call("threads_lookup_profile_posts", { username: "threads", limit: 5, since: "2026-01-01" });
    expect(threadsGet).toHaveBeenCalledWith(
      "/profile_posts",
      expect.objectContaining({ username: "threads", limit: 5, since: "2026-01-01" })
    );
  });

  it("trending topics use the app token path with a country code", async () => {
    threadsAppGet.mockResolvedValueOnce({ trends: [{ title: "T", trend_id: "42" }] });
    await call("threads_get_trending_topics", { country_code: "US" });
    expect(threadsAppGet).toHaveBeenCalledWith("/trending_topics", { country_code: "US" });
    expect(threadsGet).not.toHaveBeenCalled();
  });

  it("trending posts hit /<trend_id>/posts with the post type", async () => {
    threadsAppGet.mockResolvedValueOnce({ data: [{ id: "p1", username: "x" }] });
    await call("threads_get_trending_posts", { trend_id: "42", trending_post_type: "recent" });
    expect(threadsAppGet).toHaveBeenCalledWith(
      "/42/posts",
      expect.objectContaining({ trending_post_type: "recent" })
    );
  });

  it("publish_text maps share_to_ig_story to crossreshare_to_ig on container creation", async () => {
    await call("threads_publish_text", {
      threads_user_id: "u",
      text: "hello",
      share_to_ig_story: true,
      share_to_ig_story_dark_mode: true,
    });
    expect(threadsPost).toHaveBeenCalledWith(
      "/u/threads",
      expect.objectContaining({ crossreshare_to_ig: true, crossreshare_to_ig_dark_mode: true })
    );
  });

  it("dark mode is not sent without share_to_ig_story", async () => {
    await call("threads_publish_text", {
      threads_user_id: "u",
      text: "hello",
      share_to_ig_story_dark_mode: true,
    });
    const fields = threadsPost.mock.calls[0][1];
    expect(fields.crossreshare_to_ig).toBeUndefined();
    expect(fields.crossreshare_to_ig_dark_mode).toBeUndefined();
  });

  it("publish without share params sends no crossreshare fields", async () => {
    await call("threads_publish_text", { threads_user_id: "u", text: "hello" });
    const fields = threadsPost.mock.calls[0][1];
    expect(fields.crossreshare_to_ig).toBeUndefined();
  });

  it("carousel crossreshare goes on the parent container, not items", async () => {
    await call("threads_publish_carousel", {
      threads_user_id: "u",
      items: [
        { url: "https://x.test/1.jpg", type: "IMAGE" },
        { url: "https://x.test/2.jpg", type: "IMAGE" },
      ],
      share_to_ig_story: true,
    });
    const parent = threadsPost.mock.calls.find((c) => c[1]?.media_type === "CAROUSEL");
    expect(parent?.[1].crossreshare_to_ig).toBe(true);
    const items = threadsPost.mock.calls.filter((c) => c[1]?.is_carousel_item);
    expect(items.length).toBe(2);
    for (const item of items) {
      expect(item[1].crossreshare_to_ig).toBeUndefined();
    }
  });
});

describe("MetaApiClient threads app token", () => {
  it("composes the documented inline app token", () => {
    const client = new MetaApiClient("t", "tt", undefined, { appId: "123", appSecret: "sec" });
    expect(client.threadsAppToken()).toBe("TH|123|sec");
  });

  it("is undefined without both credentials", () => {
    expect(new MetaApiClient("t", "tt", undefined, { appId: "123" }).threadsAppToken()).toBeUndefined();
    expect(new MetaApiClient("t").threadsAppToken()).toBeUndefined();
  });

  it("redacts the app secret from output", () => {
    const client = new MetaApiClient("t", "tt", undefined, { appId: "123", appSecret: "sec-value" });
    const out = client.sanitizeOutput({ message: "leak sec-value here" }) as { message: string };
    expect(out.message).not.toContain("sec-value");
  });
});
