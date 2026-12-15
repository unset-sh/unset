// GET and POST /setup/security-email: an email for confirmation codes as the member's way to confirm, through Settings
// › Security's own actions (lib/server/confirm-methods.ts). Once its code proves the address, the member goes on to
// the next step left. The address stays in the page, never in its URL.
import { redirect } from "@sveltejs/kit";
import { emailStart, emailVerify } from "#lib/server/confirm-methods.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { after } from "#lib/setup/steps.ts";
import type { Actions } from "./$types";

export const actions = {
  send: emailStart,
  verify: async (event) => {
    const result = await emailVerify(event);
    if (result === undefined || !("emailAdded" in result)) return result;
    const read = await savedSetup(event.locals, event.cookies);
    redirect(303, read.ok ? after(read.saved) : "/setup");
  },
} satisfies Actions;
