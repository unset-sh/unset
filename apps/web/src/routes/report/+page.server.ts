// GET and POST /report?subject=<did or at:// URI>&from=<path>: a report of an account, a card or a picture, with no
// script. A signed-in member reports as themselves (POST /reports, through their PDS); anyone else's report unset files
// with its moderators in its own name (POST /visitor-reports), with an address to be reached at if they leave one.
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import { isReportReason } from "#lib/profile/report.ts";
import type { Actions, PageServerLoad } from "./$types";
import { isReportSubject } from "./subject.ts";

const MAX_DETAILS = 1500;
const MAX_CONTACT = 254;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A path on this site to go back to, or the home page. */
const backOf = (from: string | null) => (from !== null && /^\/(?![/\\])[^\s]*$/.test(from) ? from : "/");

export const load: PageServerLoad = ({ url, locals }) => {
  const subject = url.searchParams.get("subject");
  if (!isReportSubject(subject)) error(404, "http.not_found");
  return { subject, back: backOf(url.searchParams.get("from")), signedIn: locals.member !== undefined };
};

export const actions = {
  default: async ({ request, cookies, locals }) => {
    const form = await request.formData();
    const subject = form.get("subject");
    const reason = form.get("reason");
    const details = form.get("details");
    const contact = form.get("contact");
    if (!isReportSubject(subject) || !isReportReason(reason) || typeof details !== "string")
      return fail(400, { error: "Choose what is wrong." });
    if (details.length > MAX_DETAILS) return fail(400, { error: `Keep the details under ${MAX_DETAILS} characters.` });
    const words = details.trim() === "" ? undefined : details.trim();
    const member = locals.member;
    if (member !== undefined) {
      const done = await services().accounts.report(member.token, subject, reason, words, locals.deadline);
      if (!done.ok) {
        const code = refusalCode(done, cookies);
        return fail(ERROR_CODES[code].status, { error: messageOf(code), refused: code === "report.refused" });
      }
      return { reported: true, childSafety: reason === "child_safety" };
    }
    const address = typeof contact === "string" ? contact.trim() : "";
    if (address !== "" && (address.length > MAX_CONTACT || !EMAIL.test(address)))
      return fail(400, { error: "Enter an email address like you@example.com, or leave it empty." });
    if (!(await services().limiter.consume("visitorReport", { ip: locals.clientIp })).ok)
      return fail(429, { error: messageOf("http.rate_limited") });
    const done = await services().accounts.visitorReport(
      {
        subject,
        reason,
        ...(words === undefined ? {} : { details: words }),
        ...(address === "" ? {} : { contact: address }),
      },
      locals.deadline,
    );
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code), refused: code === "report.refused" });
    }
    return { reported: true, childSafety: reason === "child_safety" };
  },
} satisfies Actions;
