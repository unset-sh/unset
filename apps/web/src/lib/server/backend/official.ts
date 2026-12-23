// unset's own accounts, for the official badge. Kept a minute, since the list only changes with the API's settings;
// no answer shows no badge rather than failing the page.
import type { BackendClient } from "./client.ts";

const KEEP_MS = 60_000;

export function createOfficial(client: BackendClient, now = () => Date.now()) {
  let kept: { readonly dids: readonly string[]; readonly until: number } | undefined;
  return {
    /** The DIDs of unset's own accounts, which carry the official badge; none when the API does not answer. */
    async officialAccounts(deadline: AbortSignal) {
      if (kept !== undefined && kept.until > now()) return kept.dids;
      const result = await client.api["official-accounts"].get({ fetch: { signal: deadline } }).catch(() => null);
      if (result === null || result.error) return kept?.dids ?? [];
      kept = { dids: result.data.data, until: now() + KEEP_MS };
      return kept.dids;
    },
  };
}
