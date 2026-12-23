// GET and POST /setup/terms: where the terms gate (lib/server/sign-in/email-gate.ts) sends a member who has not agreed
// to the current terms and privacy notice. Opening either document records nothing; agreeing records the versions the
// page showed, as long as they are the ones served now (#lib/legal/documents.ts), with the time, then the member goes
// on to the next step left.
import { fail, redirect } from "@sveltejs/kit";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import { after } from "#lib/setup/steps.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ locals }) => {
  const legal = locals.member?.legal;
  // Already agreed to what is served now: nothing is left here, so the roadmap picks up the next step.
  if (legal?.terms === AGREED_VERSIONS.terms && legal.privacy === AGREED_VERSIONS.privacy) redirect(303, "/setup");
  // An earlier agreement means a document changed since: the page says so.
  return { changed: legal !== null, versions: AGREED_VERSIONS };
};

export const actions = {
  default: async ({ locals, cookies, request }) => {
    const member = locals.member;
    if (member === undefined) throw new Error("setup/terms: reached without a session");
    const form = await request.formData();
    if (form.get("terms") !== AGREED_VERSIONS.terms || form.get("privacy") !== AGREED_VERSIONS.privacy)
      return fail(409, {
        error: "Our terms or privacy notice changed while this page was open. Please read them before you agree.",
      });
    const saved = await services()
      .accounts.acceptLegal(member.token, AGREED_VERSIONS, locals.deadline)
      .catch(() => null);
    if (saved === null) return fail(503, { error: messageOf("service.unavailable") });
    if (!saved.ok) {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", saved.code));
    }
    // A member agreeing for the first time is new to unset, even when their account already holds a name and a page
    // (from another app, or an unset account they deleted): they see their profile and privacy once, filled in.
    if (member.legal === null) redirect(303, "/setup/profile");
    const read = await savedSetup(locals, cookies, { agreed: true });
    redirect(303, read.ok ? after(read.saved) : "/setup");
  },
} satisfies Actions;
