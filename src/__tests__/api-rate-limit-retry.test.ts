import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import axios, { AxiosError } from "axios";
import { GRAPH_API_BASE } from "../constants.js";
import { MetaApiClient, isMetaRateLimitError } from "../services/api.js";
import { handleApiError } from "../services/utils.js";

const ORIGINAL_RETRIES = process.env.META_RATE_LIMIT_RETRIES;

function restoreEnv(): void {
  if (ORIGINAL_RETRIES === undefined) {
    delete process.env.META_RATE_LIMIT_RETRIES;
  } else {
    process.env.META_RATE_LIMIT_RETRIES = ORIGINAL_RETRIES;
  }
}

function graphError(code: number, subcode: number | undefined, message: string): AxiosError {
  return new AxiosError("Request failed with status code 400", "ERR_BAD_RESPONSE", undefined, undefined, {
    data: { error: { code, ...(subcode === undefined ? {} : { error_subcode: subcode }), message } },
    status: 400,
    statusText: "Bad Request",
    headers: {},
    config: {} as never,
  });
}

function devRateLimitError(): AxiosError {
  return graphError(80004, 2446079, "Meta dev-tier rate-limit");
}

function appRateLimitError(): AxiosError {
  return graphError(4, undefined, "(#4) Application request limit reached");
}

describe("isMetaRateLimitError", () => {
  it("matches the documented dev-tier and app rate-limit codes", () => {
    expect(isMetaRateLimitError(devRateLimitError())).toBe(true);
    expect(isMetaRateLimitError(appRateLimitError())).toBe(true);
    for (const code of [17, 32, 613]) {
      expect(isMetaRateLimitError(graphError(code, undefined, "rate limited"))).toBe(true);
    }
  });

  it("rejects other Graph errors and non-axios values", () => {
    expect(isMetaRateLimitError(graphError(100, undefined, "Invalid parameter"))).toBe(false);
    expect(isMetaRateLimitError(graphError(190, undefined, "token expired"))).toBe(false);
    expect(isMetaRateLimitError(graphError(80004, 1234, "other dev error"))).toBe(false);
    expect(isMetaRateLimitError(new Error("boom"))).toBe(false);
    expect(isMetaRateLimitError(null)).toBe(false);
  });
});

describe("MetaApiClient rate-limit retry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    delete process.env.META_RATE_LIMIT_RETRIES;
  });

  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("retries a GET once after 80004/2446079 and returns success", async () => {
    const get = vi.spyOn(axios, "get")
      .mockRejectedValueOnce(devRateLimitError())
      .mockResolvedValueOnce({ data: { success: true } });

    const result = new MetaApiClient("userToken").get<{ success: boolean }>("/me");
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    await expect(result).resolves.toEqual({ success: true });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenNthCalledWith(1, `${GRAPH_API_BASE}/me`, {
      params: { access_token: "userToken" },
      timeout: 30000,
    });
  });

  it("retries a GET after a code 4 application request limit", async () => {
    const get = vi.spyOn(axios, "get")
      .mockRejectedValueOnce(appRateLimitError())
      .mockResolvedValueOnce({ data: { ok: 1 } });

    const result = new MetaApiClient("userToken").get("/me");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(result).resolves.toEqual({ ok: 1 });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("backs off 2s/5s/10s and gives up after three retries", async () => {
    const get = vi.spyOn(axios, "get").mockRejectedValue(devRateLimitError());

    const result = new MetaApiClient("userToken").get("/me");
    const assertion = expect(result).rejects.toMatchObject({
      response: { data: { error: { code: 80004, error_subcode: 2446079 } } },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(get).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(get).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(get).toHaveBeenCalledTimes(4);
  });

  it("surfaces retry-later guidance once retries are exhausted", async () => {
    vi.spyOn(axios, "get").mockRejectedValue(devRateLimitError());

    const result = new MetaApiClient("userToken").get("/me");
    const failure = result.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = await failure;

    const message = handleApiError(error);
    expect(message).toContain("Meta rate limit reached (80004/2446079)");
    expect(message).toContain("retry the request later");
  });

  it("does not retry non-rate-limit errors", async () => {
    const get = vi.spyOn(axios, "get").mockRejectedValue(graphError(100, undefined, "Invalid parameter"));

    await expect(new MetaApiClient("userToken").get("/me")).rejects.toMatchObject({
      response: { data: { error: { code: 100 } } },
    });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("retries writes: rate-limit responses are rejected before anything is applied", async () => {
    const post = vi.spyOn(axios, "post")
      .mockRejectedValueOnce(devRateLimitError())
      .mockResolvedValueOnce({ data: { id: "post_1" } });

    const result = new MetaApiClient("userToken").post<{ id: string }>("/page/feed", { message: "hi" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(result).resolves.toEqual({ id: "post_1" });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("honours META_RATE_LIMIT_RETRIES=0", async () => {
    process.env.META_RATE_LIMIT_RETRIES = "0";
    const get = vi.spyOn(axios, "get").mockRejectedValue(devRateLimitError());

    await expect(new MetaApiClient("userToken").get("/me")).rejects.toMatchObject({
      response: { data: { error: { code: 80004 } } },
    });
    expect(get).toHaveBeenCalledTimes(1);
  });
});
