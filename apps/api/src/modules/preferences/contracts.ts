// What the preferences routes call: the caller's sh.unset.actor.preferences record in their private space
// (domains/profile/preferences.ts), for their own DID only. No Elysia here.
import type { Did } from "../../domains/identity/index.ts";
import type { Preferences } from "../../shared/records/preferences.ts";
import type { PreferencesEdit } from "../../domains/profile/preferences.ts";

type Failure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";

export type PreferencesPort = {
  get(did: Did): Promise<{ ok: true; preferences: Preferences } | { ok: false; reason: Failure }>;
  edit(
    did: Did,
    edit: PreferencesEdit,
  ): Promise<{ ok: true; preferences: Preferences } | { ok: false; reason: Failure | "invalid_request" }>;
};
