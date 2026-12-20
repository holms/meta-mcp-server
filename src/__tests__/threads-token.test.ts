import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

vi.mock("axios", () => ({
  default: { get: vi.fn() },
}));

import axios from "axios";
import { ThreadsTokenManager } from "../services/threads-token.js";

const mockedGet = vi.mocked(axios.get);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "threads-token-test-"));
  mockedGet.mockReset();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeState(token: string, expiresAt: number) {
  writeFileSync(join(dir, "threads-token.json"), JSON.stringify({ access_token: token, expires_at: expiresAt }));
}

describe("ThreadsTokenManager", () => {
  it("uses the env token when no state file exists", () => {
    const m = new ThreadsTokenManager("env-token", dir);
    expect(m.getToken()).toBe("env-token");
  });

  it("prefers a valid persisted token over the env token", () => {
    writeState("persisted-token", Date.now() + 30 * 86400000);
    const m = new ThreadsTokenManager("env-token", dir);
    expect(m.getToken()).toBe("persisted-token");
  });

  it("falls back to the env token when the persisted one is expired", () => {
    writeState("expired-token", Date.now() - 1000);
    const m = new ThreadsTokenManager("env-token", dir);
    expect(m.getToken()).toBe("env-token");
  });

  it("refresh swaps in the new token and persists it with an expiry", async () => {
    const now = Date.now();
    mockedGet.mockResolvedValueOnce({ data: { access_token: "fresh-token", expires_in: 5184000 } });
    const m = new ThreadsTokenManager("env-token", dir, () => now);
    const ok = await m.refresh();
    expect(ok).toBe(true);
    expect(m.getToken()).toBe("fresh-token");
    expect(mockedGet).toHaveBeenCalledWith(
      "https://graph.threads.net/refresh_access_token",
      expect.objectContaining({
        params: expect.objectContaining({
          grant_type: "th_refresh_token",
          access_token: "env-token",
        }),
      })
    );
    const persisted = JSON.parse(readFileSync(join(dir, "threads-token.json"), "utf8"));
    expect(persisted.access_token).toBe("fresh-token");
    expect(persisted.expires_at).toBe(now + 5184000 * 1000);
  });

  it("refresh keeps the current token when the API call fails", async () => {
    mockedGet.mockRejectedValueOnce(new Error("network down"));
    const m = new ThreadsTokenManager("env-token", dir);
    const ok = await m.refresh();
    expect(ok).toBe(false);
    expect(m.getToken()).toBe("env-token");
    expect(existsSync(join(dir, "threads-token.json"))).toBe(false);
  });

  it("refresh works without an app secret (the endpoint needs none)", async () => {
    mockedGet.mockResolvedValueOnce({ data: { access_token: "fresh-token", expires_in: 5184000 } });
    const m = new ThreadsTokenManager("env-token", dir);
    expect(await m.refresh()).toBe(true);
    expect(m.getToken()).toBe("fresh-token");
    expect(mockedGet).toHaveBeenCalledWith(
      "https://graph.threads.net/refresh_access_token",
      expect.objectContaining({
        params: expect.not.objectContaining({ client_secret: expect.anything() }),
      })
    );
  });

  it("refresh is a no-op without a token", async () => {
    const m = new ThreadsTokenManager(undefined, dir);
    expect(await m.refresh()).toBe(false);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it("start() refreshes immediately when expiry is unknown, failures stay silent", async () => {
    mockedGet.mockResolvedValueOnce({ data: { access_token: "fresh-token", expires_in: 5184000 } });
    const m = new ThreadsTokenManager("env-token", dir);
    m.start();
    await vi.waitFor(() => expect(m.getToken()).toBe("fresh-token"));
    m.stop();
  });

  it("start() does not refresh when the persisted token is far from expiry", async () => {
    writeState("persisted-token", Date.now() + 40 * 86400000);
    const m = new ThreadsTokenManager("env-token", dir);
    m.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(mockedGet).not.toHaveBeenCalled();
    expect(m.getToken()).toBe("persisted-token");
    m.stop();
  });
});
