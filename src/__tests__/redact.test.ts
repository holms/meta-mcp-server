import { describe, expect, it, vi } from "vitest";
import axios from "axios";
import { MetaApiClient, scrubPaging } from "../services/api.js";
import { redactOutput, sanitizeTransport } from "../services/redact.js";

const TOKEN = "EAA-user-token";
const THREADS_TOKEN = "THR-threads-token";
const PAGE_TOKEN = "EAA-page-token";

const paged = (token: string) => ({
  data: [{ id: "1" }],
  paging: {
    next: `https://graph.facebook.com/v21.0/me/feed?access_token=${token}&after=abc`,
    previous: `https://graph.facebook.com/v21.0/me/feed?access_token=${token}&before=xyz`,
    cursors: { after: "abc", before: "xyz" },
  },
});

describe("scrubPaging", () => {
  it("strips access_token from top-level paging URLs", () => {
    const result = scrubPaging(paged(TOKEN)) as ReturnType<typeof paged>;
    expect(result.paging.next).not.toContain(TOKEN);
    expect(result.paging.next).toContain("after=abc");
    expect(result.paging.previous).not.toContain(TOKEN);
    expect(result.paging.cursors).toEqual({ after: "abc", before: "xyz" });
  });

  it("strips access_token from paging objects nested in expanded fields", () => {
    const data = {
      data: [
        {
          id: "post1",
          comments: {
            data: [
              {
                id: "c1",
                comments: { paging: { next: `https://graph.facebook.com/v21.0/c1/comments?access_token=${TOKEN}` } },
              },
            ],
            paging: { next: `https://graph.facebook.com/v21.0/post1/comments?access_token=${TOKEN}&after=zzz` },
          },
        },
      ],
      paging: { next: `https://graph.facebook.com/v21.0/me/feed?access_token=${TOKEN}` },
    };

    const result = scrubPaging(data);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).not.toContain("access_token=");
    expect(result.data[0].comments.paging.next).toContain("after=zzz");
  });

  it("leaves non-paging objects and malformed URLs alone", () => {
    const data = {
      paging: { next: "not a url access_token=abc" },
      other: { next: `https://example.com/?access_token=${TOKEN}` },
    };
    const result = scrubPaging(data);
    expect(result.other.next).toContain(TOKEN);
  });
});

describe("scrubbing on every client response path", () => {
  it("scrubs post responses", async () => {
    const post = vi.spyOn(axios, "post").mockResolvedValueOnce({ data: paged(TOKEN) });
    const client = new MetaApiClient(TOKEN);
    const result = (await client.post("/me/feed", { message: "hi" })) as ReturnType<typeof paged>;
    expect(result.paging.next).not.toContain(TOKEN);
    post.mockRestore();
  });

  it("scrubs delete responses", async () => {
    const del = vi.spyOn(axios, "delete").mockResolvedValueOnce({ data: paged(TOKEN) });
    const client = new MetaApiClient(TOKEN);
    const result = (await client.delete("/123")) as ReturnType<typeof paged>;
    expect(result.paging.next).not.toContain(TOKEN);
    del.mockRestore();
  });

  it("scrubs threads post and delete responses", async () => {
    const post = vi.spyOn(axios, "post").mockResolvedValueOnce({ data: paged(THREADS_TOKEN) });
    const del = vi.spyOn(axios, "delete").mockResolvedValueOnce({ data: paged(THREADS_TOKEN) });
    const client = new MetaApiClient(TOKEN, THREADS_TOKEN);

    const posted = (await client.threadsPost("/me/threads", { text: "hi" })) as ReturnType<typeof paged>;
    const deleted = (await client.threadsDelete("/456")) as ReturnType<typeof paged>;

    expect(posted.paging.next).not.toContain(THREADS_TOKEN);
    expect(deleted.paging.next).not.toContain(THREADS_TOKEN);
    post.mockRestore();
    del.mockRestore();
  });
});

describe("redactOutput", () => {
  it("redacts sensitive object keys at any depth", () => {
    const result = redactOutput({
      access_token: TOKEN,
      nested: { input_token: "in", refresh_token: "rt", appsecret_proof: "proof", client_secret: "cs" },
      list: [{ ACCESS_TOKEN: TOKEN }],
      keep: "value",
    }) as Record<string, unknown>;

    expect(result.access_token).toBe("[REDACTED]");
    expect(result.nested).toEqual({
      input_token: "[REDACTED]",
      refresh_token: "[REDACTED]",
      appsecret_proof: "[REDACTED]",
      client_secret: "[REDACTED]",
    });
    expect((result.list as Array<Record<string, string>>)[0].ACCESS_TOKEN).toBe("[REDACTED]");
    expect(result.keep).toBe("value");
  });

  it("redacts token query params in plain text", () => {
    const text = `GET https://graph.facebook.com/v21.0/me?access_token=${TOKEN}&fields=id failed`;
    const result = redactOutput(text) as string;
    expect(result).not.toContain(TOKEN);
    expect(result).toContain("access_token=[REDACTED]");
    expect(result).toContain("fields=id");
  });

  it("redacts JSON embedded in a text block", () => {
    const result = redactOutput(
      JSON.stringify({ id: "1", access_token: TOKEN, url: `https://x.test/?input_token=${TOKEN}` })
    ) as string;
    const parsed = JSON.parse(result) as Record<string, unknown>;
    expect(parsed.access_token).toBe("[REDACTED]");
    expect(parsed.id).toBe("1");
    expect(parsed.url).toContain("input_token=[REDACTED]");
  });

  it("leaves ordinary text untouched", () => {
    const text = "# Pages (1)\n\n## Test Page (`123`)\n- **Fans**: 100";
    expect(redactOutput(text)).toBe(text);
  });
});

describe("MetaApiClient.sanitizeOutput", () => {
  it("redacts literal user, threads, and cached page token values", () => {
    const client = new MetaApiClient(TOKEN, THREADS_TOKEN);
    client.cachePageToken("p1", PAGE_TOKEN);

    const result = client.sanitizeOutput({
      content: [{ type: "text", text: `tokens ${TOKEN} ${THREADS_TOKEN} ${PAGE_TOKEN}` }],
    }) as { content: Array<{ text: string }> };

    expect(result.content[0].text).toBe("tokens [REDACTED] [REDACTED] [REDACTED]");
  });

  it("redacts URL-encoded token values in error text", () => {
    const client = new MetaApiClient(TOKEN);
    const text = `Request failed: https://graph.facebook.com/v21.0/me?access_token=${encodeURIComponent(TOKEN)}`;
    const result = client.sanitizeOutput(text) as string;
    expect(result).not.toContain(TOKEN);
    expect(result).not.toContain(encodeURIComponent(TOKEN));
  });
});

describe("sanitizeTransport", () => {
  it("redacts outbound messages before they hit the wire", async () => {
    const sent: unknown[] = [];
    const transport = {
      send: vi.fn((message: unknown) => {
        sent.push(message);
        return Promise.resolve();
      }),
    };
    const client = new MetaApiClient(TOKEN);

    sanitizeTransport(transport as never, client);
    await transport.send({
      result: { content: [{ type: "text", text: `token ${TOKEN} url?access_token=${TOKEN}` }] },
      error: { message: `failed with access_token=${TOKEN}` },
    });

    const serialized = JSON.stringify(sent[0]);
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).toContain("[REDACTED]");
  });
});
