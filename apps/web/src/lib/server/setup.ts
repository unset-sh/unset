// What the setup roadmap (#lib/setup/steps.ts) reads for a member: their profile record and their ways to confirm
// (a passkey, an authenticator app or an email for codes), side by side. A gone session sends them to sign in again; any other refusal is the code the page shows.
import { type Cookies, redirect } from "@sveltejs/kit";
import { withErrorParam, type ErrorCode } from "#lib/errors/index.ts";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import type { Saved } from "#lib/setup/steps.ts";
import type { ChatSetup } from "#lib/shell/nav.ts";
import type { Accounts } from "./backend/accounts.ts";
import { services } from "./compose.ts";
import { config } from "./runtime.ts";
import { dropCookie } from "./sign-in/cookies.ts";
import type { Member } from "./sign-in/session.ts";

/** Chat's own setup state, or null when it cannot say. The shell and the roadmap both show it, so a request asks once. */
export const chatSetupOf = (locals: App.Locals, member: Member): Promise<ChatSetup | null> =>
  (locals.chatSetup ??= services()
    .accounts.chatSetup(member.token, locals.deadline)
    .catch(() => null));

export async function savedSetup(
  locals: App.Locals,
  cookies: Cookies,
  known: {
    /** Set by the terms page right after it saved, before the session read carries it. */
    agreed?: boolean;
    /** The member's profile, when the page reads it too. */
    profile?: ReturnType<Accounts["profile"]>;
  } = {},
): Promise<{ ok: true; saved: Saved } | { ok: false; code: ErrorCode }> {
  const member = locals.member;
  if (member === undefined) throw new Error("setup: reached without a session");
  const accounts = services().accounts;
  const [profile, passkeys, chatSetup, page] = await Promise.all([
    known.profile ?? accounts.profile(member.token, locals.deadline),
    accounts.confirmMethods(member.token, locals.deadline),
    // Optional: chat not answering leaves Messages optional rather than failing the roadmap.
    config.CHAT_ORIGIN === undefined ? null : chatSetupOf(locals, member),
    // Optional too: a page that cannot be read leaves the privacy choice as done rather than asking again.
    accounts.visibility(member.token, locals.deadline).catch(() => null),
  ]);
  for (const read of [profile, passkeys]) {
    if (read.ok) continue;
    if (read.sessionEnded) {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", read.code));
    }
    return { ok: false, code: read.code };
  }
  return {
    ok: true,
    saved: {
      legal:
        known.agreed === true ||
        (member.legal?.terms === AGREED_VERSIONS.terms && member.legal.privacy === AGREED_VERSIONS.privacy),
      // A member who went on to choose who sees their page finished this step; removing their name later does not
      // reopen it, the page falls back to their handle.
      profile: (profile.ok && profile.profile.displayName !== undefined) || (page?.ok === true && page.chosen === true),
      privacy: page?.ok !== true || page.chosen !== false,
      passkey:
        passkeys.ok &&
        (passkeys.methods.passkeys > 0 || passkeys.methods.authenticator || passkeys.methods.email !== null),
      chat: config.CHAT_ORIGIN !== undefined,
      chatSetup,
    },
  };
}
