// Deleting the caller's unset.sh account through Better Auth's own `deleteUser`, whose `beforeDelete` runs the erasure
// (better-auth.ts). No Better Auth type leaves this file. The account route checks the member's fresh confirmation
// first (`PasskeysPort.gate`); that is the proof, in place of Better Auth's one-day `freshAge`. So this calls
// `deleteUser` with a delete token, the plugin's own way past `freshAge` (the verification row
// `delete-account-<token>` whose value is the user's id), minted here for this one call and never sent anywhere.
import { randomBytes } from "node:crypto";
import { APIError } from "better-auth/api";
import { ErasureIncomplete } from "../../modules/account/erasure.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { AccountsPort, DeleteOutcome } from "../../modules/account/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import { asCaller, type Auth, keepVerification, readSession, recordsLeftKey } from "./better-auth.ts";
import { deletingWith } from "./deletion-claim.ts";
import { NEVER } from "./deletion-requests.ts";

/** Long enough for the one call it is minted for; the erasure runs after the token is used up. */
const DELETE_TOKEN_S = 60;

/**
 * `alone` runs one deletion at a time for a DID, and no sign-in beside it, until the user is gone: a second deletion
 * then finds no session, and a sign-in makes a new account the first no longer touches. Its `lost` aborts when that no
 * longer holds, and nothing further is deleted.
 */
export function createAccounts(
  auth: Auth,
  log: Logger,
  alone: <T>(did: Did, work: (lost: AbortSignal) => Promise<T>) => Promise<T>,
): AccountsPort {
  return {
    async delete(headers, clearRecords, claim) {
      const memberOf = async () => {
        const found = await readSession(auth, headers);
        const did = parseDid(found?.session.did ?? "");
        return found === null || did === null ? null : { did, userId: found.user.id };
      };
      const asked = await memberOf();
      if (asked === null) return "no_session";
      let started = false;
      let recordsLeft = false;
      const remove = async (lost: AbortSignal): Promise<DeleteOutcome> => {
        // Another deletion may have had the account before this one's turn came.
        const member = await memberOf();
        if (member?.did !== asked.did) return "no_session";
        // They were told that their records stay, and another deletion, which had the account until now, took some.
        if (clearRecords === undefined && !claim.begun && (await claim.begunSince())) return "deletion_changed";
        const stop = claim.lost === undefined ? lost : AbortSignal.any([lost, claim.lost]);
        const held: { request: string | undefined; gone: boolean } = { request: claim.request, gone: false };
        // What goes from the member's server does not come back, so that it began is kept first, however it was asked
        // for: whoever signs in next is told, and a cancel hears that it is too late. A server that could not be reached
        // deleted nothing, and nothing has begun.
        const starting = async () => {
          const begun = await claim.commit();
          held.gone = begun === null;
          if (begun === null) throw new Error("account: the deletion request is gone");
          held.request = begun.request;
        };
        const { internalAdapter } = await auth.$context;
        const identifier = recordsLeftKey(member.userId);
        const leaving = async () => {
          // False when an earlier try has it on record already.
          await internalAdapter.reserveVerificationValue({ identifier, value: "left", expiresAt: NEVER });
        };
        const cleared = await clearRecords?.(member.did, stop, leaving, starting, (why) =>
          log.warn("account.records_failed", why),
        );
        if (held.gone) throw new Error("account: the deletion request is gone");
        if (cleared === "session_ended") return "session_ended";
        if (stop.aborted) throw new Error("account: a lock is lost");
        if (cleared === "refused") return "records_refused";
        if (cleared === "failed") return "records_failed";
        const known = cleared === "ok" && (await internalAdapter.findVerificationValue(identifier)) !== null;
        if (typeof cleared === "object" || known) {
          recordsLeft = true;
          // In how many places only, at least one where an earlier try found them: a collection's name is whatever the
          // app that made it chose.
          log.warn("account.records_left", { count: typeof cleared === "object" ? cleared.left : 1 });
        }
        started = true;
        const token = randomBytes(32).toString("base64url");
        await keepVerification(internalAdapter, {
          identifier: `delete-account-${token}`,
          value: member.userId,
          expiresAt: new Date(Date.now() + DELETE_TOKEN_S * 1000),
        });
        await deletingWith({ request: held.request }, () =>
          asCaller(auth, headers, () => auth.api.deleteUser({ headers, body: { token } })),
        );
        return recordsLeft ? "ok_records_left" : "ok";
      };
      try {
        return await alone(asked.did, remove);
      } catch (error) {
        if (!started) {
          log.warn("account.erase_incomplete", { reason: "start" });
          return "failed";
        }
        if (error instanceof APIError && error.status === "UNAUTHORIZED") return "no_session";
        if (error instanceof ErasureIncomplete) {
          // The step only: no DID, user id or localpart.
          log.warn("account.erase_incomplete", { reason: error.step });
          if (error.step === "start") return "failed";
          return recordsLeft ? "unfinished_records_left" : "unfinished";
        }
        throw error;
      }
    },
  };
}
