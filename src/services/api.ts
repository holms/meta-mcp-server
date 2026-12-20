import axios, { AxiosError } from "axios";
import { GRAPH_API_BASE, THREADS_API_BASE } from "../constants.js";
import { redactOutput } from "./redact.js";

function removeAccessTokenFromUrl(value: string): string {
  try {
    const url = new URL(value);
    url.searchParams.delete("access_token");
    return url.toString();
  } catch {
    return value
      .replace(/([?&])access_token=[^&]*(&?)/gi, (_match, separator, followingSeparator) =>
        followingSeparator ? separator : ""
      )
      .replace(/\?&/, "?")
      .replace(/[?&]$/, "");
  }
}

/**
 * Graph and Threads responses copy the request's access_token into
 * paging.next / paging.previous, including paging objects nested inside
 * expanded fields (e.g. post comments). Strip it at every depth so tokens
 * never leave this process.
 */
export function scrubPaging<T>(data: T): T {
  const visit = (current: unknown, insidePaging = false): void => {
    if (Array.isArray(current)) {
      for (const item of current) visit(item, insidePaging);
      return;
    }
    if (!current || typeof current !== "object") return;

    const record = current as Record<string, unknown>;
    for (const [key, child] of Object.entries(record)) {
      if (insidePaging && (key === "next" || key === "previous") && typeof child === "string") {
        record[key] = removeAccessTokenFromUrl(child);
      } else {
        visit(child, key === "paging");
      }
    }
  };

  visit(data);
  return data;
}

/** Thrown for problems the caller must fix, such as a missing token or page grant. */
export class MetaUserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetaUserError";
  }
}

// Documented Meta throttling codes. Rate-limit responses are rejected before
// the request is processed, so nothing was applied and retrying is safe for
// reads and writes alike.
const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);

function extractMetaErrorDetails(error: unknown): { code?: number; error_subcode?: number } | null {
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  const candidates: unknown[] = [record];
  if (record.response && typeof record.response === "object") {
    candidates.push((record.response as Record<string, unknown>).data);
  }
  if (record.data && typeof record.data === "object") {
    candidates.push(record.data);
  }
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const metaError = (candidate as Record<string, unknown>).error;
    if (!metaError || typeof metaError !== "object") continue;
    const { code, error_subcode } = metaError as Record<string, unknown>;
    if (typeof code === "number") {
      return {
        code,
        error_subcode: typeof error_subcode === "number" ? error_subcode : undefined,
      };
    }
  }
  return null;
}

export function isMetaRateLimitError(error: unknown): boolean {
  const metaError = extractMetaErrorDetails(error);
  if (!metaError || metaError.code === undefined) return false;
  if (metaError.code === 80004 && metaError.error_subcode === 2446079) return true;
  return META_RATE_LIMIT_CODES.has(metaError.code);
}

export class MetaApiClient {
  // Kept short on purpose: Meta throttling limits take minutes to hours to
  // clear, so long in-call waits only risk MCP client timeouts. Worst case is
  // ~17s of backoff plus request time.
  private static readonly RATE_LIMIT_RETRY_BACKOFF_MS = [2_000, 5_000, 10_000] as const;

  private readonly userToken: string;
  private readonly threadsTokenProvider: () => string | undefined;
  private readonly adLibraryToken: string | undefined;
  private readonly pageTokenCache = new Map<string, string>();
  private readonly pageTokenRefreshes = new Map<string, Promise<string>>();

  constructor(
    userToken: string,
    threadsToken?: string | (() => string | undefined),
    adLibraryToken?: string,
    threadsAppCredentials?: { appId?: string; appSecret?: string }
  ) {
    this.userToken = userToken;
    // A provider keeps long-running processes on the refreshed token when the
    // ThreadsTokenManager rotates it; a plain string is the static case.
    this.threadsTokenProvider = typeof threadsToken === "function" ? threadsToken : () => threadsToken;
    this.adLibraryToken = adLibraryToken;
    this.threadsAppId = threadsAppCredentials?.appId;
    this.threadsAppSecret = threadsAppCredentials?.appSecret;
  }

  private readonly threadsAppId: string | undefined;
  private readonly threadsAppSecret: string | undefined;

  /**
   * Threads app access token for app-level APIs (trending topics, oEmbed).
   * The documented inline form is `TH|<app id>|<app secret>` — no generation
   * request needed.
   */
  threadsAppToken(): string | undefined {
    if (!this.threadsAppId || !this.threadsAppSecret) return undefined;
    return `TH|${this.threadsAppId}|${this.threadsAppSecret}`;
  }

  requireThreadsAppToken(): string {
    const token = this.threadsAppToken();
    if (!token) {
      throw new MetaUserError(
        "This endpoint needs a Threads app access token. " +
          "Set THREADS_APP_ID and THREADS_APP_SECRET in your MCP config env " +
          "(Threads app credentials from the app's use case Settings page)."
      );
    }
    return token;
  }

  async threadsAppGet<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
    const token = this.requireThreadsAppToken();
    const response = await this.withRateLimitRetry(`GET ${path} (app)`, () =>
      axios.get(`${THREADS_API_BASE}${path}`, {
        params: { access_token: token, ...params },
        timeout: 30000,
      })
    );
    return scrubPaging(response.data) as T;
  }

  requireUserToken(): void {
    if (!this.userToken) {
      throw new MetaUserError(
        "META_ACCESS_TOKEN is not configured. " +
          "Add it to your MCP server config under env: { \"META_ACCESS_TOKEN\": \"your_token\" }. " +
          "Get a token from https://developers.facebook.com/tools/explorer/"
      );
    }
  }

  async get<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
    this.requireUserToken();
    const response = await this.withRateLimitRetry(`GET ${path}`, () =>
      axios.get(`${GRAPH_API_BASE}${path}`, {
        params: { access_token: this.userToken, ...params },
        timeout: 30000,
      })
    );
    return scrubPaging(response.data) as T;
  }

  async getWithToken<T>(
    path: string,
    token: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const request = (accessToken: string) =>
      this.withRateLimitRetry(`GET ${path}`, () =>
        axios.get(`${GRAPH_API_BASE}${path}`, {
          params: { ...params, access_token: accessToken },
          timeout: 30000,
        })
      );
    try {
      return scrubPaging((await request(token)).data) as T;
    } catch (error) {
      const detail = (error as AxiosError<{ error?: { code?: number; error_subcode?: number } }>)?.response?.data?.error;
      const pages = [...this.pageTokenCache.entries()].filter(([, cached]) => cached === token);
      if (detail?.code !== 190 || detail.error_subcode !== 2069032 || pages.length !== 1) throw error;
      const pageId = pages[0][0];
      let refresh = this.pageTokenRefreshes.get(pageId);
      if (!refresh) {
        refresh = this.refreshPageToken(pageId, token);
        this.pageTokenRefreshes.set(pageId, refresh);
      }
      let freshToken: string;
      try {
        freshToken = await refresh;
      } finally {
        if (this.pageTokenRefreshes.get(pageId) === refresh) this.pageTokenRefreshes.delete(pageId);
      }
      // Call the raw request once, not getWithToken, so a second error cannot recurse.
      return scrubPaging((await request(freshToken)).data) as T;
    }
  }

  private async refreshPageToken(pageId: string, staleToken: string): Promise<string> {
    let after: string | undefined;
    const seen = new Set<string>();
    for (let page = 0; page < 10; page++) {
      const result = await this.get<{ data: Array<{ id: string; access_token?: string }>; paging?: { next?: string; cursors?: { after?: string } } }>(
        "/me/accounts", { fields: "id,access_token", limit: 100, ...(after ? { after } : {}) }
      );
      const match = result.data.find((entry) => entry.id === pageId);
      if (match?.access_token) {
        // Preserve a newer token installed by another request while this read was pending.
        const current = this.pageTokenCache.get(pageId);
        const fresh = current && current !== staleToken ? current : match.access_token;
        this.pageTokenCache.set(pageId, fresh);
        return fresh;
      }
      const cursor = result.paging?.cursors?.after;
      if (!result.paging?.next || !cursor || seen.has(cursor)) break;
      seen.add(cursor);
      after = cursor;
    }
    throw new MetaUserError(`Could not refresh access for Page ${pageId}. Call meta_list_pages to verify the current Page grant.`);
  }

  async post<T>(
    path: string,
    fields: Record<string, unknown> = {},
    token?: string
  ): Promise<T> {
    this.requireUserToken();
    const body = new URLSearchParams();
    body.append("access_token", token ?? this.userToken);
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null) {
        body.append(
          key,
          typeof value === "object" ? JSON.stringify(value) : String(value)
        );
      }
    }
    const response = await this.withRateLimitRetry(`POST ${path}`, () =>
      axios.post(`${GRAPH_API_BASE}${path}`, body, {
        timeout: 30000,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      })
    );
    return scrubPaging(response.data) as T;
  }

  // Resumable-upload transfer step: POSTs to a Meta-provided rupload URL.
  // The OAuth token goes in a header (not the body) and the remote file URL
  // goes in the `file_url` header per the video upload protocol.
  async postUploadUrl<T>(
    uploadUrl: string,
    fileUrl: string,
    token: string
  ): Promise<T> {
    const response = await this.withRateLimitRetry("POST upload-url", () =>
      axios.post(uploadUrl, null, {
        timeout: 120000,
        headers: {
          Authorization: `OAuth ${token}`,
          file_url: fileUrl,
        },
      })
    );
    return scrubPaging(response.data) as T;
  }

  // Multipart POST for chunked binary uploads (e.g. ad video transfer phase).
  // `fileField` carries the binary payload as a Blob; other fields are text.
  async postMultipart<T>(
    path: string,
    fields: Record<string, string>,
    fileField: string,
    fileName: string,
    data: Buffer
  ): Promise<T> {
    this.requireUserToken();
    const form = new FormData();
    form.append("access_token", this.userToken);
    for (const [key, value] of Object.entries(fields)) {
      form.append(key, value);
    }
    form.append(fileField, new Blob([data]), fileName);
    const response = await this.withRateLimitRetry(`POST ${path} (multipart)`, () =>
      axios.post(`${GRAPH_API_BASE}${path}`, form, { timeout: 300000 })
    );
    return scrubPaging(response.data) as T;
  }

  async delete<T>(
    path: string,
    token?: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    this.requireUserToken();
    const response = await this.withRateLimitRetry(`DELETE ${path}`, () =>
      axios.delete(`${GRAPH_API_BASE}${path}`, {
        params: { access_token: token ?? this.userToken, ...params },
        timeout: 30000,
      })
    );
    return scrubPaging(response.data) as T;
  }

  // Page token management
  cachePageToken(pageId: string, token: string): void {
    this.pageTokenCache.set(pageId, token);
  }

  getPageToken(pageId: string): string | undefined {
    return this.pageTokenCache.get(pageId);
  }

  requirePageToken(pageId: string): string {
    const token = this.pageTokenCache.get(pageId);
    if (!token) {
      throw new MetaUserError(
        `No access token cached for page ${pageId}. ` +
          `Call meta_list_pages first to load page tokens, then use the page ID from those results.`
      );
    }
    return token;
  }

  getUserToken(): string {
    return this.userToken;
  }

  // The Ad Library API only accepts user access tokens from an
  // identity-verified person — system user tokens are rejected with error
  // 2332002 regardless of permissions. META_AD_LIBRARY_TOKEN carries that
  // user token; when unset we fall back to the main token (which itself is a
  // user token in some setups).
  getAdLibraryToken(): string {
    return this.adLibraryToken ?? this.userToken;
  }

  private getRateLimitRetries(): number {
    const parsed = Number.parseInt(process.env.META_RATE_LIMIT_RETRIES ?? "", 10);
    const retries = Number.isFinite(parsed)
      ? parsed
      : MetaApiClient.RATE_LIMIT_RETRY_BACKOFF_MS.length;
    return Math.min(Math.max(retries, 0), MetaApiClient.RATE_LIMIT_RETRY_BACKOFF_MS.length);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Retries only documented Meta throttling responses (rejected before the
  // request runs, so writes are safe to retry). Any other error propagates
  // immediately.
  private async withRateLimitRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const maxRetries = this.getRateLimitRetries();
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (error) {
        if (attempt >= maxRetries || !isMetaRateLimitError(error)) throw error;
        const backoffMs = MetaApiClient.RATE_LIMIT_RETRY_BACKOFF_MS[attempt];
        console.error(
          `[meta-api] Meta rate-limit for ${label}; retrying in ${backoffMs / 1000}s (${attempt + 1}/${maxRetries})`
        );
        await this.sleep(backoffMs);
      }
    }
  }

  getPageTokenCount(): number {
    return this.pageTokenCache.size;
  }

  /**
   * Redact configured secrets (user, Threads, and cached page tokens) from
   * anything headed for the MCP transport. Outgoing API requests are never
   * passed through this.
   */
  sanitizeOutput<T>(message: T): T {
    return redactOutput(message, [this.userToken, this.threadsTokenProvider(), this.threadsAppSecret, ...this.pageTokenCache.values()]);
  }

  // Threads API methods (different base URL)
  requireThreadsToken(): string {
    const token = this.threadsTokenProvider();
    if (!token) {
      throw new MetaUserError(
        "No THREADS_ACCESS_TOKEN configured. " +
          "Set it in your MCP config env to use Threads tools."
      );
    }
    return token;
  }

  hasThreadsToken(): boolean {
    return !!this.threadsTokenProvider();
  }

  async threadsGet<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
    const token = this.requireThreadsToken();
    const response = await this.withRateLimitRetry(`GET ${path}`, () =>
      axios.get(`${THREADS_API_BASE}${path}`, {
        params: { access_token: token, ...params },
        timeout: 30000,
      })
    );
    return scrubPaging(response.data) as T;
  }

  async threadsPost<T>(path: string, fields: Record<string, unknown> = {}): Promise<T> {
    const token = this.requireThreadsToken();
    const body = new URLSearchParams();
    body.append("access_token", token);
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null) {
        body.append(
          key,
          typeof value === "object" ? JSON.stringify(value) : String(value)
        );
      }
    }
    const response = await this.withRateLimitRetry(`POST ${path}`, () =>
      axios.post(`${THREADS_API_BASE}${path}`, body, {
        timeout: 30000,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      })
    );
    return scrubPaging(response.data) as T;
  }

  async threadsDelete<T>(path: string): Promise<T> {
    const token = this.requireThreadsToken();
    const response = await this.withRateLimitRetry(`DELETE ${path}`, () =>
      axios.delete(`${THREADS_API_BASE}${path}`, {
        params: { access_token: token },
        timeout: 30000,
      })
    );
    return scrubPaging(response.data) as T;
  }

  /**
   * Polls a container's status until it's FINISHED or max attempts reached.
   * Used for video processing in Instagram (reels, stories, carousels) and Threads.
   * @param containerId Container ID to poll
   * @param platform 'instagram' or 'threads' — determines API and status field name
   * @param maxAttempts Maximum number of 5-second intervals to wait (default 12 = 60s)
   * @returns The final status string
   */
  async pollContainerStatus(
    containerId: string,
    platform: "instagram" | "threads" = "instagram",
    maxAttempts = 12
  ): Promise<string> {
    const statusField = platform === "threads" ? "status" : "status_code";
    let statusCode = "IN_PROGRESS";

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // Check first, then sleep — saves 5s on fast completions
      const result = platform === "threads"
        ? await this.threadsGet<Record<string, string>>(`/${containerId}`, { fields: statusField })
        : await this.get<Record<string, string>>(`/${containerId}`, { fields: statusField });
      statusCode = result[statusField] ?? "IN_PROGRESS";
      if (statusCode !== "IN_PROGRESS") break;
      await new Promise((r) => setTimeout(r, 5000));
    }

    return statusCode;
  }
}
