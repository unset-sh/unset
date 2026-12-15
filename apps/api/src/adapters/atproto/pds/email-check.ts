// Asking a member's PDS whether their email is confirmed (domains/identity/email.ts): com.atproto.server.getSession
// over pdsCall, on the member's own grant. The PDS includes `email` and `emailConfirmed` only when the grant allows
// `account:email` read, and leaves both out otherwise (bluesky-social/atproto packages/pds/src/api/com/atproto/server/
// getSession.ts `output()`), so a missing `emailConfirmed` is a grant without that scope, not an unconfirmed email.
// Only `did` and `emailConfirmed` leave the call: the address is never read into a variable, kept or logged. The one
// exception is lost-passkey recovery's single send (docs/decisions/0004-recovery-proves-identity-inside-unset.md).
import type { EmailAnswer } from "../../../domains/identity/email.ts";
import type { Did } from "../../../domains/identity/index.ts";
import type { PdsContext, PdsResult } from "./pds-call.ts";
import type { PdsCall } from "./repo-record.ts";

/** How long one check may take in all, the OAuth session's restore included: it runs inside a page's session read. */
export const EMAIL_CHECK_MS = 3_000;

export type EmailRead = { readonly did: string; readonly emailConfirmed: unknown };

/** The PDS's answer as the domain's. Anything but a boolean for the DID asked about is no answer. */
export function answerOf(result: PdsResult<EmailRead>, did: Did): EmailAnswer {
  switch (result.kind) {
    case "ok": {
      const { value } = result;
      if (value.did !== did) return "unavailable";
      if (value.emailConfirmed === undefined) return "unknown_scope";
      if (typeof value.emailConfirmed !== "boolean") return "unavailable";
      return value.emailConfirmed ? "confirmed" : "unconfirmed";
    }
    case "scope_missing":
      return "unknown_scope";
    case "auth_dead":
      return "ended";
    case "transient":
    case "rejected":
      return "unavailable";
    default: {
      const unexpected: never = result;
      return unexpected;
    }
  }
}

export function createEmailCheck(pdsCall: PdsCall, timeoutMs = EMAIL_CHECK_MS) {
  return async (did: Did): Promise<EmailAnswer> => {
    // Its own deadline, so pdsCall stops before another attempt and answers transient once it fires (pds-call.ts).
    const ctx: PdsContext = {
      memo: new Map(),
      deadline: AbortSignal.timeout(timeoutMs),
      deadlineAt: performance.now() + timeoutMs,
    };
    const call = pdsCall(
      ctx,
      did,
      async (agent): Promise<EmailRead> => {
        const { data } = await agent.com.atproto.server.getSession();
        return { did: data.did, emailConfirmed: data.emailConfirmed };
      },
      { idempotent: true, timeoutMs },
    ).then((result) => answerOf(result, did));
    // pdsCall bounds each attempt, not the restore before it (a token refresh behind the account's lock), so the whole
    // call is raced against the same deadline. A late restore finishes on its own; its answer is dropped.
    const late = new Promise<EmailAnswer>((resolve) => {
      if (ctx.deadline.aborted) resolve("unavailable");
      ctx.deadline.addEventListener("abort", () => resolve("unavailable"), { once: true });
    });
    return Promise.race([call, late]);
  };
}
