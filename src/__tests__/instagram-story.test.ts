import { beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MetaApiClient } from "../services/api.js";
import { registerInstagramTools } from "../tools/instagram.js";

describe("meta_publish_instagram_story", () => {
  const tools = new Map<string, any>();
  const post = vi.fn();
  const pollContainerStatus = vi.fn();

  const setup = () => {
    tools.clear();
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    registerInstagramTools(server, { post, pollContainerStatus } as unknown as MetaApiClient);
    return tools.get("meta_publish_instagram_story");
  };

  const call = (tool: any, args: any) => tool.run(tool.config.inputSchema.parse({ ig_account_id: "ig1", media_url: "https://example.com/x", ...args }));

  beforeEach(() => {
    post.mockReset().mockImplementation(async (path: string) =>
      path.endsWith("/media_publish") ? { id: "media1" } : { id: "container1" });
    pollContainerStatus.mockReset().mockResolvedValue("FINISHED");
  });

  it("polls an IMAGE story container until FINISHED before publishing", async () => {
    const tool = setup();
    const result = await call(tool, { media_type: "IMAGE" });
    expect(pollContainerStatus).toHaveBeenCalledWith("container1", "instagram");
    expect(post.mock.calls.map(([p]) => p)).toEqual(["/ig1/media", "/ig1/media_publish"]);
    expect(result.content[0].text).toContain("media1");
  });

  it("polls a VIDEO story container before publishing", async () => {
    const tool = setup();
    await call(tool, { media_type: "VIDEO" });
    expect(pollContainerStatus).toHaveBeenCalledWith("container1", "instagram");
    expect(post.mock.calls.map(([p]) => p)).toEqual(["/ig1/media", "/ig1/media_publish"]);
  });

  it("returns a structured error with the container ID when the container never finishes", async () => {
    const tool = setup();
    pollContainerStatus.mockResolvedValue("IN_PROGRESS");
    const result = await call(tool, { media_type: "IMAGE", response_format: "json" });
    expect(result.isError).toBe(true);
    expect(post.mock.calls.some(([p]) => p.endsWith("/media_publish"))).toBe(false);
    const detail = JSON.parse(result.content[0].text);
    expect(detail.container_id).toBe("container1");
    expect(detail.container_status).toBe("IN_PROGRESS");
  });

  it("includes the container ID when publishing fails after container creation", async () => {
    const tool = setup();
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/media_publish")) throw new Error("media_publish denied");
      return { id: "container1" };
    });
    const result = await call(tool, { media_type: "VIDEO", response_format: "json" });
    expect(result.isError).toBe(true);
    const detail = JSON.parse(result.content[0].text);
    expect(detail.container_id).toBe("container1");
    expect(detail.container_status).toBe("FINISHED");
    expect(detail.error).toContain("media_publish denied");
  });

  it("does not invent a container ID when container creation itself fails", async () => {
    const tool = setup();
    post.mockRejectedValue(new Error("container create failed"));
    const result = await call(tool, { media_type: "IMAGE" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain("Container ID");
  });
});

describe("broadcast channel deprecation stubs", () => {
  const tools = new Map<string, any>();
  const get = vi.fn();
  const post = vi.fn();

  beforeEach(() => {
    tools.clear();
    get.mockReset();
    post.mockReset();
    const server = { registerTool(name: string, config: any, run: any) { tools.set(name, { config, run }); } } as unknown as McpServer;
    registerInstagramTools(server, { get, post } as unknown as MetaApiClient);
  });

  for (const name of ["meta_get_broadcast_channel_messages", "meta_send_broadcast_channel_message"]) {
    it(`${name} returns IG_BROADCAST_CHANNELS_DEPRECATED without calling Meta`, async () => {
      const tool = tools.get(name);
      const args = name.includes("send")
        ? { channel_id: "c1", message: "hi" }
        : { channel_id: "c1" };
      const result = await tool.run(tool.config.inputSchema.parse(args));
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("IG_BROADCAST_CHANNELS_DEPRECATED");
      expect(get).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
    });
  }
});
