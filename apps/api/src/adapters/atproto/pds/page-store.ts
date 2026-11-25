// The profile domain's PageStore: the member's main page, their sh.unset.actor.page record under the key "self"
// (packages/lexicons/lexicons/sh/unset/actor/page.json), through the record store every record in their repo uses.
import type { PageStore } from "../../../domains/profile/operations.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../domains/profile/visibility.ts";
import { createRecordStore, RECORD_OPERATION_MS } from "./record-store.ts";
import type { PdsCall } from "./repo-record.ts";

export const MAIN_PAGE_ADDRESS = { collection: PAGE_COLLECTION, rkey: MAIN_PAGE } as const;

export function createPageStore(pdsCall: PdsCall, operationMs = RECORD_OPERATION_MS): PageStore {
  return createRecordStore(pdsCall, MAIN_PAGE_ADDRESS, operationMs);
}
