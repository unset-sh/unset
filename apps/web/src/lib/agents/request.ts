// How the consent page (routes/connect) words an agent's request.

/** What each scope lets an agent do, as one plain sentence. */
const SCOPE_SENTENCES: Readonly<Record<string, string>> = {
  "profile.read": "See your page as the public sees it.",
  offline_access: "Keep this access without asking you again.",
};

export const scopeSentence = (scope: string): string => SCOPE_SENTENCES[scope] ?? `Use “${scope}”.`;

/** The host an agent's address names, or null when it names none a person can check. */
export function hostOf(address: string | undefined): string | null {
  if (address === undefined || !URL.canParse(address)) return null;
  const url = new URL(address);
  return url.protocol === "https:" || url.protocol === "http:" ? url.host : null;
}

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

/** Who the page says the browser goes back to: a host, or an app's scheme. */
export const returnPlace = (address: string): string | null =>
  returnAddress(address) === null ? null : (hostOf(address) ?? new URL(address).protocol.slice(0, -1));
