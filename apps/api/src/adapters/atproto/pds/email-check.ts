// Asking a member's PDS whether their email is confirmed (domains/identity/email.ts): com.atproto.server.getSession
// over pdsCall, on the member's own grant. The PDS includes `email` and `emailConfirmed` only when the grant allows
// `account:email` read, and leaves both out otherwise (bluesky-social/atproto packages/pds/src/api/com/atproto/server/
// getSession.ts `output()`), so a missing `emailConfirmed` is a grant without that scope, not an unconfirmed email.
// `createEmailCheck` lets only `did` and `emailConfirmed` leave its answer. `createAccountEmail` reads the address too,
// only when it is confirmed, for the one code that lets a member with nothing but a passkey delete their account
// without script (adapters/auth/confirmations.ts); its caller keeps it no longer than that code, and never logs it.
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

/**
 * The caller's getSession on their PDS, mapped by `answer`, within `timeoutMs` in all. pdsCall bounds each attempt,
 * not the restore before it (a token refresh behind the account's lock), so the whole call is raced against the same
 * deadline. A late restore finishes on its own; its answer is dropped.
 */
async function readSession<T>(
  pdsCall: PdsCall,
  did: Did,
  timeoutMs: number,
  answer: (result: PdsResult<EmailRead & { readonly email: unknown }>) => T,
  late: T,
): Promise<T> {
  // Its own deadline, so pdsCall stops before another attempt and answers transient once it fires (pds-call.ts).
  const ctx: PdsContext = {
    memo: new Map(),
    deadline: AbortSignal.timeout(timeoutMs),
    deadlineAt: performance.now() + timeoutMs,
  };
  const call = pdsCall(
    ctx,
    did,
    async (agent) => {
      const { data } = await agent.com.atproto.server.getSession();
      return { did: data.did, emailConfirmed: data.emailConfirmed, email: data.email };
    },
    { idempotent: true, timeoutMs },
  ).then(answer);
  const timedOut = new Promise<T>((resolve) => {
    if (ctx.deadline.aborted) resolve(late);
    ctx.deadline.addEventListener("abort", () => resolve(late), { once: true });
  });
  return Promise.race([call, timedOut]);
}

export function createEmailCheck(pdsCall: PdsCall, timeoutMs = EMAIL_CHECK_MS) {
  return (did: Did): Promise<EmailAnswer> =>
    readSession(pdsCall, did, timeoutMs, (result) => answerOf(result, did), "unavailable");
}

/** The confirmed address on a member's PDS, or why there is none to send to. */
export type AccountEmail = { readonly email: string } | Exclude<EmailAnswer, "confirmed">;

export function createAccountEmail(pdsCall: PdsCall, timeoutMs = EMAIL_CHECK_MS) {
  return (did: Did): Promise<AccountEmail> =>
    readSession(
      pdsCall,
      did,
      timeoutMs,
      (result): AccountEmail => {
        const answer = answerOf(result, did);
        if (answer !== "confirmed") return answer;
        const email = result.kind === "ok" ? result.value.email : undefined;
        return typeof email === "string" && /^[^\s@]+@[^\s@]+$/u.test(email) ? { email } : "unavailable";
      },
      "unavailable",
    );
}
