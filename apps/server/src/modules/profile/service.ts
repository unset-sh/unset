// What the profile routes call: the profile operations (src/domains/profile/operations.ts `createProfiles`), for the
// caller's own DID only. No Elysia here: the controller (./index.ts) turns each outcome into an HTTP answer.
import type { Did } from "../../domains/identity/index.ts";

export type ProfileView = { readonly did: string; readonly handle?: string; readonly displayName?: string };
type ProfileReadFailure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";
type ProfileWriteFailure = ProfileReadFailure | "name_invalid" | "name_too_long" | "conflict" | "record_invalid";

export type ProfilesPort = {
  get(did: Did): Promise<{ ok: true; profile: ProfileView } | { ok: false; reason: ProfileReadFailure }>;
  setDisplayName(
    did: Did,
    displayName: string,
  ): Promise<{ ok: true; profile: ProfileView } | { ok: false; reason: ProfileWriteFailure }>;
};
