// How a member's public repo is reached with no session: for a page their grant does not read, to ask whether their PDS
// still serves them, and for the index of public records.
import { boundAtprotoFetch } from "../libs/atproto/bounded-fetch.ts";
import type { Identity } from "../libs/atproto/identity.ts";
import { readHostStatus } from "../libs/atproto/pds/host-status.ts";
import type { PublicRepos } from "../libs/atproto/pds/page-store.ts";
import { libraryFetch, type NetGuard } from "../libs/egress/index.ts";
import type { Did } from "../shared/identity/index.ts";

export function wirePublicRepos(guard: NetGuard, identity: Pick<Identity, "pdsOf">) {
  const publicRepos: PublicRepos = {
    fetch: boundAtprotoFetch(libraryFetch(guard)),
    pdsOf: (did, options) => identity.pdsOf(did, { ...options, noCache: true }),
  };
  return {
    publicRepos,
    /** Whether the member's PDS serves them; undefined when it could not be asked. */
    hostStatus: async (did: Did) => readHostStatus(publicRepos.fetch, await publicRepos.pdsOf(did), did),
  };
}
