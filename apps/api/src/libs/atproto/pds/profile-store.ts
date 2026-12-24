// The profile domain's ProfileStore: the member's sh.unset.actor.profile record (./profile-record.ts), through the
// record store every record in their repo uses (./record-store.ts).
import type { ProfileStore } from "../../../modules/profile/operations.ts";
import { PROFILE } from "./profile-record.ts";
import { createRecordStore } from "./record-store.ts";
import type { PdsCall } from "./repo-record.ts";

export function createProfileStore(pdsCall: PdsCall): ProfileStore {
  return createRecordStore(pdsCall, PROFILE);
}
