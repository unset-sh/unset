// The profile domain's PageStore: the member's main page, their sh.unset.actor.page record under the key "self"
// (packages/lexicons/lexicons/sh/unset/actor/page.json), through the record store every record in their repo uses.
import type { Did } from "../../../domains/identity/index.ts";
import type { PageStore } from "../../../domains/profile/operations.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../domains/page/visibility.ts";
import type { Fetch } from "../../egress/library-fetch.ts";
import { readPublicRecord } from "./public-record.ts";
import { createRecordStore, RECORD_OPERATION_MS } from "./record-store.ts";
import type { PdsCall } from "./repo-record.ts";

export const MAIN_PAGE_ADDRESS = { collection: PAGE_COLLECTION, rkey: MAIN_PAGE } as const;

export function createPageStore(pdsCall: PdsCall, operationMs = RECORD_OPERATION_MS): PageStore {
  return createRecordStore(pdsCall, MAIN_PAGE_ADDRESS, operationMs);
}

/** How a member's public repo is reached with no session: the guarded fetch, and where their DID document says it is. */
export type PublicRepos = { readonly fetch: Fetch; readonly pdsOf: (did: Did) => Promise<URL | null> };

/**
 * `store`, which reads a page from its member's public repo when their grant did not read it, whatever the reason: the
 * page record is public. A grant can have ended, lack the permission, or wait for a sign-in server that is down while
 * the PDS answers, and a page left unread for that would be closed though anyone can read it.
 */
export const readWithoutGrant = (store: PageStore, { fetch, pdsOf }: PublicRepos): PageStore => ({
  ...store,
  async load(did) {
    const loaded = await store.load(did);
    if (loaded.ok) return loaded;
    const pds = await pdsOf(did).catch(() => null);
    if (pds === null) return loaded;
    const read = await readPublicRecord(fetch, pds, did, PAGE_COLLECTION, MAIN_PAGE);
    if (read.ok) return { ok: true, value: read.value };
    return read.reason === "not_found" ? { ok: true, value: null } : loaded;
  },
});
