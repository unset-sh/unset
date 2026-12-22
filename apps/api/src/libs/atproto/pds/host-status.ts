// Whether a PDS serves an account, by its own answer (com.atproto.sync.getRepoStatus), asked with no
// session.
import { XrpcResponseError } from "@atproto/lex-client";
import { com } from "@unset-sh/lexicons/atproto";
import type { Fetch } from "../../egress/library-fetch.ts";
import { type DidString, publicClient } from "./repo-client.ts";

export type HostStatus = { readonly active: boolean; readonly status?: string };

/**
 * Undefined when `service` could not be asked (a transport failure, a 5xx or a rate limit). A host that does not hold
 * the account, or does not know the method, does not serve it.
 */
export async function readHostStatus(fetch: Fetch, service: URL, did: string): Promise<HostStatus | undefined> {
  try {
    const { body } = await publicClient(fetch, service).xrpc(com.atproto.sync.getRepoStatus, {
      params: { did: did as DidString },
    });
    if (body.did !== did) return undefined;
    return { active: body.active, ...(body.status === undefined ? {} : { status: body.status }) };
  } catch (error: unknown) {
    if (!(error instanceof XrpcResponseError)) return undefined;
    const { status } = error;
    return status === 501 || (status < 500 && status !== 429) ? { active: false } : undefined;
  }
}
