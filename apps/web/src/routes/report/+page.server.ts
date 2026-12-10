// GET and POST /report?subject=<did or at:// URI>: a report anyone can send, signed in or not. Unset files it with
// its moderators in its own name (the API's POST /visitor-reports); the reporter may leave an address to be reached at.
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

export const load: PageServerLoad = ({ url }) => {
  const subject = url.searchParams.get("subject");
  if (!isReportSubject(subject)) error(404, "http.not_found");
  return { subject };
};

export const actions: Actions = {
  default: async ({ request, cookies, locals }) => {
    const form = await request.formData();
    const subject = form.get("subject");
    const reason = form.get("reason");
    const details = form.get("details");
    const contact = form.get("contact");
    if (!isReportSubject(subject) || !isReportReason(reason) || typeof details !== "string")
      return fail(400, { error: "Choose what is wrong." });
    if (details.length > MAX_DETAILS) return fail(400, { error: `Keep the details under ${MAX_DETAILS} characters.` });
    const address = typeof contact === "string" ? contact.trim() : "";
    if (address !== "" && (address.length > MAX_CONTACT || !EMAIL.test(address)))
      return fail(400, { error: "Enter an email address like you@example.com, or leave it empty." });
    const done = await services().accounts.visitorReport(
      {
        subject,
        reason,
        ...(details.trim() === "" ? {} : { details: details.trim() }),
        ...(address === "" ? {} : { contact: address }),
      },
      locals.deadline,
    );
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code) });
    }
    return { reported: true, childSafety: reason === "child_safety" };
  },
};
