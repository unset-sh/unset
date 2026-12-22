// Whether a PDS serves an account, by its own answer (com.atproto.sync.getRepoStatus), asked with no
// session.
import { com } from "@unset-sh/lexicons/atproto";
import type { Fetch } from "../../egress/library-fetch.ts";
import { isRefusal, notFound } from "./pds-errors.ts";
import { type DidString, publicClient } from "./repo-client.ts";

export type HostStatus = { readonly active: boolean; readonly status?: string };

/**
 * Inactive only on `service`'s own word: `active: false`, or that it holds no such account. Undefined on anything else,
 * which is asked again later while the account stays as hidden as it was. That includes a PDS without this method
 * (501): it has not said that it does not serve the account, and it answers once it is updated.
 */
export async function readHostStatus(fetch: Fetch, service: URL, did: string): Promise<HostStatus | undefined> {
  try {
    const { body } = await publicClient(fetch, service).xrpc(com.atproto.sync.getRepoStatus, {
      params: { did: did as DidString },
    });
    if (body.did !== did) return undefined;
    return { active: body.active, ...(body.status === undefined ? {} : { status: body.status }) };
  } catch (error: unknown) {
    return isRefusal(error, notFound("RepoNotFound")) ? { active: false } : undefined;
  }
}
