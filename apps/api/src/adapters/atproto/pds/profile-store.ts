// The profile domain's ProfileStore: the member's sh.unset.actor.profile record (./profile-record.ts), through the
// record store every record in their repo uses (./record-store.ts).
import type { ProfileStore } from "../../../domains/profile/operations.ts";
import { PROFILE } from "./profile-record.ts";
import { createRecordStore, RECORD_OPERATION_MS } from "./record-store.ts";
import type { PdsCall } from "./repo-record.ts";

/** How long one profile operation may take, read and write together. */
export const PROFILE_OPERATION_MS = RECORD_OPERATION_MS;

export function createProfileStore(pdsCall: PdsCall, operationMs = PROFILE_OPERATION_MS): ProfileStore {
  return createRecordStore(pdsCall, PROFILE, operationMs);
}
