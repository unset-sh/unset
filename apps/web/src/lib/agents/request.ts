// How the consent page (routes/connect) words an agent's request.
import { returnAddress } from "@unset-sh/server-kit/return-address";

export { returnAddress };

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

/** Who the page says the browser goes back to: a host, or an app's scheme. */
export const returnPlace = (address: string): string | null =>
  returnAddress(address) === null ? null : (hostOf(address) ?? new URL(address).protocol.slice(0, -1));
