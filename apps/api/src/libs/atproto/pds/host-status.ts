// Whether a PDS serves an account, by its own answer (com.atproto.sync.getRepoStatus, @atproto/api 0.32.7), asked
// with no session.
import type { Fetch } from "../../egress/library-fetch.ts";
import { publicAgent } from "./public-record.ts";

export type HostStatus = { readonly active: boolean; readonly status?: string };

/**
 * Undefined when `service` could not be asked (a transport failure, a 5xx or a rate limit). A host that does not hold
 * the account, or does not know the method, does not serve it.
 */
export async function readHostStatus(fetch: Fetch, service: URL, did: string): Promise<HostStatus | undefined> {
  try {
    const { data } = await publicAgent(fetch, service).com.atproto.sync.getRepoStatus({ did });
    if (data.did !== did) return undefined;
    return { active: data.active === true, ...(data.status === undefined ? {} : { status: data.status }) };
  } catch (error: unknown) {
    const code = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
    const refused = typeof code === "number" && (code === 501 || (code >= 400 && code < 500 && code !== 429));
    return refused ? { active: false } : undefined;
  }
}
