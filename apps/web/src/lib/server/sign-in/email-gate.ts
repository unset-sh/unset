// The confirmed-email gate: only members whose sign-in server says their email is confirmed use unset.sh's member
// pages. Backend asks that server and caches the answer (apps/api src/domains/identity/email.ts); this decides, from
// the answer the session read already carries, whether a route may run. An anti-abuse and contact measure, not an
// access-control boundary: backend authorizes every operation through `may()` whatever this says. So `unknown` (a
// sign-in from before unset.sh asked to read the email, or a server that has not answered yet) passes rather than
// locking out members the gate cannot judge; only a server that said "not confirmed" sends a member to confirm.
import type { ErrorCode } from "../../errors/index.ts";
import type { EmailStatus, LegalVersions, Refusal } from "../accounts/index.ts";
import type { RoutePolicy } from "../http/policy.ts";

/** Where members who have not agreed to the current terms and privacy notice are sent; its policy is `onboarding`. */
export const TERMS_PATH = "/setup/terms";

/**
 * `terms` sends the member to TERMS_PATH: they never agreed, or agreed to a version older than the one served now.
 * Checked before the email, as setup asks for them in that order. Only `required` routes are gated.
 */
export function termsGate(
  session: RoutePolicy["session"],
  agreed: LegalVersions | null,
  current: LegalVersions,
): "pass" | "terms" {
  if (session !== "required") return "pass";
  return agreed?.terms === current.terms && agreed.privacy === current.privacy ? "pass" : "terms";
}

/** Where members whose email is not confirmed are sent; its policy is `session: "onboarding"`, so it is never gated. */
export const VERIFY_EMAIL_PATH = "/setup/email";

/** `verify` sends the member to VERIFY_EMAIL_PATH; `pass` lets the route run. Only `required` routes are gated. */
export function emailGate(session: RoutePolicy["session"], email: EmailStatus): "pass" | "verify" {
  return session === "required" && email === "unconfirmed" ? "verify" : "pass";
}

/** Where a member whose email passes goes from the verify page: where a sign-in lands (sign-in.ts `completeSignIn`). */
export const SIGNED_IN_PATH = "/setup/continue";

/**
 * What the verify page does after the member asked for a check (`checkEmail`, or null when backend could not
 * answer): carry on when the server now says confirmed (or cannot say, as the gate lets `unknown` through), sign in
 * again when the session is gone, and otherwise stay and say why.
 */
export function afterEmailCheck(
  checked: { readonly ok: true; readonly email: EmailStatus } | Refusal | null,
): { readonly next: "continue" } | { readonly next: "sign_in"; readonly code: ErrorCode } | VerifyNotice {
  if (checked === null) return { next: "stay", notice: "unavailable" };
  if (!checked.ok) {
    if (checked.sessionEnded) return { next: "sign_in", code: checked.code };
    return { next: "stay", notice: "unavailable" };
  }
  return checked.email === "unconfirmed" ? { next: "stay", notice: "still_unconfirmed" } : { next: "continue" };
}

/** The verify page stays, saying the server still says "not confirmed", or that it did not answer. */
export type VerifyNotice = { readonly next: "stay"; readonly notice: "still_unconfirmed" | "unavailable" };
