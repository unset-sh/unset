// How the consent page (routes/connect) words an agent's request.

/** What each scope lets an agent do, as one plain sentence. */
const SCOPE_SENTENCES: Readonly<Record<string, string>> = {
  "profile.read": "See your page as the public sees it.",
};

export const scopeSentence = (scope: string): string => SCOPE_SENTENCES[scope] ?? `Use “${scope}”.`;

/** The host an agent's address names, or null when it names none a person can check. */
export function hostOf(address: string | undefined): string | null {
  if (address === undefined || !URL.canParse(address)) return null;
  const url = new URL(address);
  return url.protocol === "https:" || url.protocol === "http:" ? url.host : null;
}

/** Schemes a browser must never be sent to, whatever the authorization server answered. */
const UNSAFE_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "blob:", "file:"]);

/** `address` when the browser may be sent there to return to the agent (its app may use its own scheme), else null. */
export function returnAddress(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  return UNSAFE_SCHEMES.has(url.protocol) || url.username !== "" || url.password !== "" ? null : url.href;
}
