// Where a browser may be sent back to an agent that asked a member for access: the API decides it before it records an
// answer, and web asks again before it navigates. It has a path of its own, as pages import it too.

/** This device. RFC 8252 §8.3 advises against `localhost`, but Claude Code and Cursor register it. */
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
/**
 * A native app's own scheme: a domain name reversed, so a top-level domain and at least one more label (RFC 8252 §7.1
 * and §8.4). No scheme is allowed by its name. An agent connects only with the redirect URIs its metadata document lists,
 * and those of the known ones, read on 2026-12-23, are all https or loopback:
 * https://claude.ai/oauth/mcp-oauth-client-metadata, https://claude.ai/oauth/claude-code-client-metadata,
 * https://chatgpt.com/oauth/client.json, https://vscode.dev/oauth/client-metadata.json,
 * https://cursor.com/oauth/mcp-client.json, https://zed.dev/oauth/client-metadata.json and
 * https://goose-docs.ai/oauth/client-metadata.json.
 */
const APP_SCHEME = /^(?:[a-z]{2,}|xn--[a-z0-9-]+)(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+:$/;

/** `address` when the browser may be sent there to return to the agent (https, http on this device only, or an app's reverse-domain scheme), else null. */
export function returnAddress(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.username !== "" || url.password !== "") return null;
  const allowed =
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.has(url.hostname)) ||
    APP_SCHEME.test(url.protocol);
  return allowed ? url.href : null;
}
