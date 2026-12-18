import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { MetaApiClient } from "./api.js";

// Redact at the MCP transport boundary, including JSON embedded in text blocks
// and tokens carried in Graph API pagination URLs. API requests stay untouched.
export function redactOutput<T>(value: T, secrets: Array<string | undefined> = []): T {
  const knownSecrets = secrets.filter((secret): secret is string => !!secret);
  const visit = (item: unknown): unknown => {
    if (typeof item === "string") {
      try {
        const parsed: unknown = JSON.parse(item);
        if (parsed !== null && typeof parsed === "object") return JSON.stringify(visit(parsed), null, 2);
      } catch { /* Ordinary text, rather than a JSON content block. */ }
      let text = item.replace(/([?&](?:access_token|input_token|appsecret_proof)=)[^&\s"<>]+/gi, "$1[REDACTED]");
      for (const secret of knownSecrets) {
        text = text.split(secret).join("[REDACTED]");
        text = text.split(encodeURIComponent(secret)).join("[REDACTED]");
      }
      return text;
    }
    if (Array.isArray(item)) return item.map(visit);
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [
        key,
        /^(access_token|input_token|refresh_token|appsecret_proof|client_secret)$/i.test(key)
          ? "[REDACTED]" : visit(child),
      ]));
    }
    return item;
  };
  return visit(value) as T;
}

/**
 * Run every outbound protocol message through the client's output redaction so
 * tool results and error text cannot leak tokens, no matter which code path
 * produced them.
 */
export function sanitizeTransport(transport: Transport, client: MetaApiClient): void {
  const send = transport.send.bind(transport);
  transport.send = (message, options) => send(client.sanitizeOutput(message), options);
}
