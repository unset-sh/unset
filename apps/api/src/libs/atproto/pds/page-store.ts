// How the page job reads a member's main page when their grant does not: the page record is public.
import type { Did } from "../../../shared/identity/index.ts";
import type { PageStore } from "../../../modules/profile/operations.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
import type { Fetch } from "../../egress/library-fetch.ts";
import { readLatestCommit, readPublicRecord } from "./public-record.ts";

/** How a member's public repo is reached with no session: the guarded fetch, and where their DID document says it is. */
export type PublicRepos = {
  readonly fetch: Fetch;
  readonly pdsOf: (did: Did, options?: { readonly signal?: AbortSignal }) => Promise<URL>;
};

/**
 * `store`, which reads a page, and the commit its repo is at, from its member's public repo when their grant did not read it, whatever the reason: the
 * page record is public. A grant can have ended, lack the permission, or wait for a sign-in server that is down while
 * the PDS answers, and a page left unread for that would be closed though anyone can read it.
 */
export const readWithoutGrant = (store: PageStore, { fetch, pdsOf }: PublicRepos): PageStore => ({
  ...store,
  async latestCommit(did) {
    const latest = await store.latestCommit(did);
    if (latest.ok) return latest;
    const pds = await pdsOf(did).catch(() => null);
    const read = pds === null ? undefined : await readLatestCommit(fetch, pds, did);
    return read === undefined ? latest : { ok: true, ...read };
  },
  async loadPage(did) {
    const loaded = await store.loadPage(did);
    if (loaded.ok) return loaded;
    const pds = await pdsOf(did).catch(() => null);
    if (pds === null) return loaded;
    const read = await readPublicRecord(fetch, pds, did, PAGE_COLLECTION, MAIN_PAGE);
    if (read.ok) return { ok: true, value: read.value, cid: read.cid ?? null };
    return read.reason === "not_found" ? { ok: true, value: null } : loaded;
  },
});
