import axios from "axios";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const REFRESH_ENDPOINT = "https://graph.threads.net/refresh_access_token";
const REFRESH_GRANT = "th_refresh_token";
// Refresh when fewer than this many milliseconds remain before expiry.
const REFRESH_WINDOW_MS = 14 * 24 * 3600 * 1000;
// How often a running process re-checks expiry (threads tokens live 60 days,
// so a daily check is plenty).
const PERIODIC_CHECK_MS = 24 * 3600 * 1000;

interface ThreadsTokenState {
  access_token: string;
  // Unix epoch milliseconds when the token stops working.
  expires_at: number;
}

/**
 * Keeps a long-lived Threads user token valid indefinitely.
 *
 * Long-lived Threads tokens last 60 days. Meta refreshes them without a new
 * consent screen via `GET /refresh_access_token?grant_type=th_refresh_token`
 * — no app secret needed — but only while the old token is still valid, so
 * the refresh must happen before expiry. This manager refreshes proactively
 * and persists the result in `<stateDir>/threads-token.json`, so the token
 * chain survives restarts and never requires the OAuth dance again.
 */
export class ThreadsTokenManager {
  private currentToken: string | undefined;
  private expiresAt = 0;
  private readonly stateFile: string;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    envToken: string | undefined,
    stateDir: string,
    private readonly now: () => number = () => Date.now()
  ) {
    this.stateFile = join(stateDir, "threads-token.json");
    const state = this.loadState();
    // A persisted refreshed token wins over the env var: it is a descendant of
    // it with a known expiry. If the state file is already expired the env
    // token is the better bet — the user may have rotated it manually.
    if (state && state.expires_at > this.now()) {
      this.currentToken = state.access_token;
      this.expiresAt = state.expires_at;
    } else {
      this.currentToken = envToken;
    }
  }

  getToken(): string | undefined {
    return this.currentToken;
  }

  canRefresh(): boolean {
    return !!this.currentToken;
  }

  /**
   * Refresh-on-startup when needed, then arm the periodic check. Never throws —
   * a failed refresh must not take down the server (the current token usually
   * still works, and the next periodic check retries).
   */
  start(): void {
    if (!this.currentToken) return;
    const needsInitialRefresh = this.expiresAt === 0 || this.expiresAt - this.now() < REFRESH_WINDOW_MS;
    if (needsInitialRefresh) {
      void this.refresh().catch(() => undefined);
    } else {
      // Expiry known and far away — nothing to do until the timer fires, but
      // persist anyway so restarts keep the expiry bookkeeping.
      this.persist();
    }
    this.timer = setInterval(() => {
      if (this.expiresAt - this.now() < REFRESH_WINDOW_MS) {
        void this.refresh().catch(() => undefined);
      }
    }, PERIODIC_CHECK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Exchange the current token for a fresh 60-day one and persist it.
   * Returns true when a new token is in place.
   */
  async refresh(): Promise<boolean> {
    if (!this.currentToken) return false;
    try {
      const response = await axios.get(REFRESH_ENDPOINT, {
        params: {
          grant_type: REFRESH_GRANT,
          access_token: this.currentToken,
        },
        timeout: 30000,
      });
      const data = response.data as { access_token?: string; expires_in?: number };
      if (!data.access_token || !data.expires_in) return false;
      this.currentToken = data.access_token;
      this.expiresAt = this.now() + data.expires_in * 1000;
      this.persist();
      return true;
    } catch {
      // Keep the current token — it may still be valid. The periodic check
      // retries; operators can regenerate manually if it finally expires.
      return false;
    }
  }

  private loadState(): ThreadsTokenState | undefined {
    try {
      if (!existsSync(this.stateFile)) return undefined;
      const parsed = JSON.parse(readFileSync(this.stateFile, "utf8")) as Partial<ThreadsTokenState>;
      if (typeof parsed.access_token !== "string" || typeof parsed.expires_at !== "number") {
        return undefined;
      }
      return parsed as ThreadsTokenState;
    } catch {
      return undefined;
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true });
      writeFileSync(
        this.stateFile,
        JSON.stringify({ access_token: this.currentToken, expires_at: this.expiresAt }),
        { mode: 0o600 }
      );
    } catch {
      // Non-fatal: worst case the next cold start refreshes again.
    }
  }
}
