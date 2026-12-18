import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerInstagramTools } from "../tools/instagram.js";
import { MetaApiClient } from "../services/api.js";

type RegisteredTool = {
  name: string;
  callback: (args: Record<string, unknown>) => Promise<any>;
};

function setup() {
  const registrations: RegisteredTool[] = [];
  const server = {
    registerTool(name: string, _config: unknown, callback: RegisteredTool["callback"]) {
      registrations.push({ name, callback });
    },
  } as unknown as McpServer;
  const client = {
    get: vi.fn(),
    getWithToken: vi.fn(),
    requirePageToken: vi.fn(),
    requireUserToken: vi.fn(),
  } as unknown as MetaApiClient;
  registerInstagramTools(server, client);
  const tool = (name: string) => {
    const found = registrations.find((r) => r.name === name);
    if (!found) throw new Error(`${name} was not registered`);
    return { callback: found.callback, client };
  };
  return { tool };
}

describe("meta_search_instagram_hashtag", () => {
  it("keeps hashtag lookup fields narrow and hashtag media fields supported", async () => {
    const { tool } = setup();
    const { callback, client } = tool("meta_search_instagram_hashtag");
    vi.mocked(client.get)
      .mockResolvedValueOnce({ data: [{ id: "hashtag-123", name: "cats" }] })
      .mockResolvedValueOnce({
        data: [
          {
            id: "media-1",
            media_type: "IMAGE",
            caption: "cats",
            like_count: 12,
            comments_count: 3,
            permalink: "https://example.com/media-1",
          },
        ],
      });

    const result = await callback({
      ig_account_id: "ig-1",
      hashtag: "cats",
      edge: "top_media",
      limit: 20,
      response_format: "json",
    });

    expect(result.isError).not.toBe(true);
    expect(client.get).toHaveBeenCalledTimes(2);
    expect(client.get).toHaveBeenNthCalledWith(
      1,
      "/ig_hashtag_search",
      { user_id: "ig-1", q: "cats", fields: "id,name" }
    );
    expect(client.get).toHaveBeenNthCalledWith(
      2,
      "/hashtag-123/top_media",
      {
        user_id: "ig-1",
        fields: "id,media_type,media_url,permalink,caption,like_count,comments_count,timestamp",
        limit: 20,
      }
    );
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.hashtag_id).toBe("hashtag-123");
  });
});

describe("meta_get_instagram_media_children", () => {
  it("requests only carousel-child-safe fields", async () => {
    const { tool } = setup();
    const { callback, client } = tool("meta_get_instagram_media_children");
    vi.mocked(client.get).mockResolvedValue({
      data: [
        {
          id: "child-1",
          media_type: "IMAGE",
          media_url: "https://example.com/child-1.jpg",
          permalink: "https://example.com/child-1",
          thumbnail_url: "https://example.com/child-1-thumb.jpg",
          timestamp: "2026-05-19T00:00:00+0000",
          username: "demo",
        },
      ],
    });

    const result = await callback({ media_id: "media-123", response_format: "json" });

    expect(result.isError).not.toBe(true);
    expect(client.get).toHaveBeenCalledWith("/media-123/children", {
      fields: "id,media_type,media_url,permalink,thumbnail_url,timestamp,username",
    });
    expect(result.content[0].text).toContain('"id": "child-1"');
  });
});
