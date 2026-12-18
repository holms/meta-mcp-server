import { describe, expect, it, vi } from "vitest";
import { registerPageTools } from "../tools/pages.js";

function setup(response: unknown) {
  const tools = new Map<string, any>();
  const getWithToken = vi.fn().mockResolvedValue(response);
  registerPageTools({ registerTool: (name: string, config: any, run: any) => tools.set(name, { config, run }) } as any,
    { requirePageToken: () => "page-token", getWithToken } as any);
  const tool = tools.get("meta_get_page_stories");
  return { getWithToken, run: (args = {}) => tool.run(tool.config.inputSchema.parse({ page_id: "123", response_format: "json", ...args })) };
}
describe("Facebook story reconciliation", () => {
  it("uses the Page token and returns actual IDs/status/URL", async () => {
    const story = { post_id: "story1", media_id: "photo1", status: "PUBLISHED", url: "https://facebook.com/stories/example" };
    const { run, getWithToken } = setup({ data: [story] });
    const result = await run();
    expect(getWithToken).toHaveBeenCalledWith("/123/stories", "page-token", { fields: "post_id,media_id,media_type,creation_time,status,url", limit: 100 });
    expect(JSON.parse(result.content[0].text)).toEqual({ page_id: "123", data: [story], complete: true });
  });
  it("keeps empty results machine readable", async () => {
    expect(JSON.parse((await setup({ data: [] }).run()).content[0].text).data).toEqual([]);
  });
  it("exposes safe cursors without leaking paging URLs or declaring completeness", async () => {
    const { run, getWithToken } = setup({ data: [], paging: { next: "https://graph.facebook.com/?access_token=secret", cursors: { after: "cursor2" } } });
    const result = await run({ after: "cursor1" });
    expect(JSON.parse(result.content[0].text)).toEqual({ page_id: "123", data: [], complete: false, next_after: "cursor2" });
    expect(result.content[0].text).not.toContain("secret");
    expect(getWithToken.mock.calls[0][2].after).toBe("cursor1");
  });
  it("fails closed on malformed or stalled pagination", async () => {
    for (const data of [{}, { data: [], paging: { next: "url" } }, { data: [], paging: { next: "url", cursors: { after: "cursor1" } } }]) {
      expect((await setup(data).run({ after: "cursor1" })).isError).toBe(true);
    }
  });
  it("does not turn a Graph failure into an empty successful list", async () => {
    const { run, getWithToken } = setup(null);
    getWithToken.mockRejectedValue(new Error("Graph denied access"));
    expect((await run()).isError).toBe(true);
  });
});
