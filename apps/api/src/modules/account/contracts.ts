// What the account route calls: deleting the caller's unset.sh account over Better Auth, implemented by
// src/adapters/auth/accounts.ts `createAccounts`. No Elysia here: the controller (./index.ts) answers each outcome.

import type { Did } from "../../domains/identity/index.ts";

/**
 * `no_session`: no live session. `sign_in_again`: the session started more than a day ago (Better Auth's `freshAge`,
 * which its `deleteUser` requires without a password). `failed`: a step of the erasure did not finish
 * (domains/account/erasure.ts); nothing that remains is lost by trying again.
 */
export type DeleteOutcome = "ok" | "no_session" | "sign_in_again" | "failed";

/**
 * Deletes every record Unset wrote on the member's own PDS, the requests and notices in others' inboxes included
 * (adapters/atproto/pds/space-repo.ts `createMemberRecordsCleanup`). `session_ended`: their grant is gone, so nothing could be deleted there.
 */
export type MemberRecordsPort = (did: Did) => Promise<"ok" | "session_ended" | "failed">;

export type AccountsPort = {
  /** Deletes the account the session belongs to, and everything unset.sh keeps about its member. */
  delete(headers: Headers): Promise<DeleteOutcome>;
};
