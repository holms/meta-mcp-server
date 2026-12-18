import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MetaApiClient } from "../services/api.js";
import { registerPageTools } from "../tools/pages.js";

describe("Facebook Page carousel publishing", () => {
  const tools = new Map<string, any>();
  const makeTool = (responses: unknown[]) => {
    tools.clear();
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    const post = vi.fn(async () => responses.shift());
    const client = { requirePageToken: () => "page-token", post } as unknown as MetaApiClient;
    registerPageTools(server, client);
    return { post, tool: tools.get("meta_publish_page_carousel") };
  };

  it("uploads each image as unpublished, then creates one ordered attached-media post", async () => {
    const { post, tool } = makeTool([{ id: "photo-1" }, { id: "photo-2" }, { id: "page_post-1" }]);
    const args = tool.config.inputSchema.parse({ page_id: "page-1", items: ["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"], message: "Caption" });
    const result = await tool.run(args);
    expect(post.mock.calls).toEqual([
      ["/page-1/photos", { url: "https://cdn.example.com/1.jpg", published: false }, "page-token"],
      ["/page-1/photos", { url: "https://cdn.example.com/2.jpg", published: false }, "page-token"],
      ["/page-1/feed", { published: true, "attached_media[0]": { media_fbid: "photo-1" }, "attached_media[1]": { media_fbid: "photo-2" }, message: "Caption" }, "page-token"],
    ]);
    expect(result.content[0].text).toContain("Facebook carousel published successfully (2 items)");
    expect(result.content[0].text).toContain("page_post-1");
  });

  it("stops before creating a feed post if an image upload fails", async () => {
    tools.clear();
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    const post = vi.fn().mockResolvedValueOnce({ id: "photo-1" }).mockRejectedValueOnce(new Error("upload failed"));
    registerPageTools(server, { requirePageToken: () => "page-token", post } as unknown as MetaApiClient);
    const tool = tools.get("meta_publish_page_carousel");
    const args = tool.config.inputSchema.parse({ page_id: "page-1", items: ["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"] });
    const result = await tool.run(args);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).not.toHaveBeenCalledWith("/page-1/feed", expect.anything(), expect.anything());
    expect(result.isError).toBe(true);
  });

  it("validates item counts, public HTTPS sources, and scheduled publishing rules", () => {
    const { tool } = makeTool([]);
    const base = { page_id: "page-1", items: ["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"] };
    expect(() => tool.config.inputSchema.parse({ ...base, items: [base.items[0]] })).toThrow();
    expect(() => tool.config.inputSchema.parse({ ...base, items: ["http://cdn.example.com/1.jpg", base.items[1]] })).toThrow();
    expect(() => tool.config.inputSchema.parse({ ...base, scheduled_publish_time: Math.floor(Date.now() / 1000) + 3600 })).toThrow("published=false");
  });
});
