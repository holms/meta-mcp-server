import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MetaApiClient } from "../services/api.js";
import { registerPageTools } from "../tools/pages.js";

describe("Facebook Page photo post", () => {
  const tools = new Map<string, any>();
  const makeTool = (response: unknown) => {
    tools.clear();
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    const post = vi.fn(async () => response);
    const client = { requirePageToken: () => "page-token", post } as unknown as MetaApiClient;
    registerPageTools(server, client);
    return { post, tool: tools.get("meta_create_photo_post") };
  };

  it("posts a photo immediately without scheduling fields by default", async () => {
    const { post, tool } = makeTool({ id: "photo-1", post_id: "page_post-1" });
    const args = tool.config.inputSchema.parse({ page_id: "page-1", url: "https://cdn.example.com/1.jpg", caption: "Caption" });
    const result = await tool.run(args);
    expect(post.mock.calls).toEqual([
      ["/page-1/photos", { url: "https://cdn.example.com/1.jpg", published: true, message: "Caption" }, "page-token"],
    ]);
    expect(result.content[0].text).toContain("Photo posted");
    expect(result.content[0].text).toContain("page_post-1");
  });

  it("passes scheduled_publish_time through with published=false", async () => {
    const { post, tool } = makeTool({ id: "photo-2", post_id: "page_post-2" });
    const ts = Math.floor(Date.now() / 1000) + 3600;
    const args = tool.config.inputSchema.parse({ page_id: "page-1", url: "https://cdn.example.com/1.jpg", published: false, scheduled_publish_time: ts });
    const result = await tool.run(args);
    expect(post.mock.calls).toEqual([
      ["/page-1/photos", { url: "https://cdn.example.com/1.jpg", published: false, scheduled_publish_time: ts }, "page-token"],
    ]);
    expect(result.content[0].text).toContain("Photo scheduled");
  });

  it("rejects scheduling with published=true, and times outside the window", () => {
    const { tool } = makeTool({});
    const base = { page_id: "page-1", url: "https://cdn.example.com/1.jpg" };
    const inAnHour = Math.floor(Date.now() / 1000) + 3600;
    expect(() => tool.config.inputSchema.parse({ ...base, scheduled_publish_time: inAnHour })).toThrow("published=false");
    expect(() => tool.config.inputSchema.parse({ ...base, published: false, scheduled_publish_time: Math.floor(Date.now() / 1000) + 60 })).toThrow("10 minutes");
    expect(() => tool.config.inputSchema.parse({ ...base, published: false, scheduled_publish_time: Math.floor(Date.now() / 1000) + 31 * 24 * 3600 })).toThrow();
  });
});
