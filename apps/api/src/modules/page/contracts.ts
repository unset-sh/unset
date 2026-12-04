// What the page routes call: who sees the caller's profile (src/domains/profile/operations.ts
// `createProfileVisibility`), for the caller's own DID only. No Elysia here: the controller (./index.ts) turns each
// outcome into an HTTP answer.
import type { Did } from "../../domains/identity/index.ts";

export type { Visibility } from "../../domains/profile/visibility.ts";
import type { Visibility } from "../../domains/profile/visibility.ts";
type ReadFailure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";
type WriteFailure = ReadFailure | "conflict" | "record_invalid" | "authorization_unavailable";

export type PagesPort = {
  /** `chosen`: the page names a level; without one it reads as public, though the member never picked it. */
  get(did: Did): Promise<{ ok: true; visibility: Visibility; chosen?: boolean } | { ok: false; reason: ReadFailure }>;
  set(
    did: Did,
    visibility: Visibility,
  ): Promise<{ ok: true; visibility: Visibility } | { ok: false; reason: WriteFailure }>;
  /** Records the page's current level with the authorizer; false when it could not. */
  sync(did: Did): Promise<boolean>;
};
