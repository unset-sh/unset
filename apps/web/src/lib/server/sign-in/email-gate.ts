// The confirmed-email gate: members whose sign-in server says their email is unconfirmed are sent to confirm it.
// An anti-abuse measure, not access control (backend authorizes every operation), so `unknown` passes.
import type { ErrorCode } from "../../errors/index.ts";
import type { EmailStatus, LegalVersions, Refusal } from "../accounts/index.ts";
import type { RoutePolicy } from "../http/policy.ts";

/** Where members who have not agreed to the current terms and privacy notice are sent; its policy is `onboarding`. */
export const TERMS_PATH = "/setup/terms";

/**
 * `terms` sends the member to TERMS_PATH: they never agreed, or agreed to an older version. Checked before the email.
 * It asks on every route that needs a session, and on pages anyone may see that show a signed-in member their own
 * shell (group `app`); never on sign-in, chat hops shown in unset.sh's chat box, or files.
 */
export function termsGate(
  policy: Pick<RoutePolicy, "group" | "session" | "framable">,
  agreed: LegalVersions | null,
  current: LegalVersions,
): "pass" | "terms" {
  const shell = policy.session === "optional" && policy.group === "app" && policy.framable !== true;
  if (policy.session !== "required" && !shell) return "pass";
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

/** What the verify page does after a check: carry on when confirmed or unknown, sign in again when the session is gone, reconnect when the grant is, else stay and say why. */
export function afterEmailCheck(
  checked: { readonly ok: true; readonly email: EmailStatus } | Refusal | null,
):
  | { readonly next: "continue" }
  | { readonly next: "reconnect" }
  | { readonly next: "sign_in"; readonly code: ErrorCode }
  | VerifyNotice {
  if (checked === null) return { next: "stay", notice: "unavailable" };
  if (!checked.ok) {
    if (checked.sessionEnded) return { next: "sign_in", code: checked.code };
    if (checked.code === "login.reconnect") return { next: "reconnect" };
    return { next: "stay", notice: "unavailable" };
  }
  return checked.email === "unconfirmed" ? { next: "stay", notice: "still_unconfirmed" } : { next: "continue" };
}

/** The verify page stays, saying the server still says "not confirmed", or that it did not answer. */
export type VerifyNotice = { readonly next: "stay"; readonly notice: "still_unconfirmed" | "unavailable" };
