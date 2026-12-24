// What the page routes call: who sees the caller's profile (src/modules/profile/operations.ts
// `createProfileVisibility`), for the caller's own DID only. No Elysia here: the controller (./index.ts) turns each
// outcome into an HTTP answer.
import type { Did } from "../../shared/identity/index.ts";
import type { Narrowing } from "../../shared/documents/narrowing.ts";

export type { Visibility } from "../../shared/documents/visibility.ts";
import type { Visibility } from "../../shared/documents/visibility.ts";
type ReadFailure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";
type WriteFailure = ReadFailure | "conflict" | "authorization_unavailable" | "inactive";

export type PagesPort = {
  /**
   * `chosen`: the page names a level; without one it reads as public, though the member never picked it. `unfinished`: a
   * change to fewer people already holds others to `visibility` but is still being written, or needs the member.
   */
  get(
    did: Did,
  ): Promise<
    | { ok: true; visibility: Visibility; chosen?: boolean; unfinished?: "moving" | "conflict"; putBack?: true }
    | { ok: false; reason: ReadFailure }
  >;
  set(
    did: Did,
    visibility: Visibility,
    withdraw: (did: Did) => Promise<boolean>,
  ): Promise<
    | { ok: true; visibility: Visibility; narrowing?: Narrowing }
    | { ok: false; reason: WriteFailure; narrowing?: Narrowing }
  >;
  /** Records the page's current level with the authorizer; false when it could not. */
  sync(did: Did): Promise<boolean>;
};
