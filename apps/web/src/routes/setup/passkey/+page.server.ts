// GET and POST /setup/passkey: the member's first passkey, through Settings › Security's own start and add. Once the
// API has verified and kept it, the member goes on to the next step left, with no stop just to say it worked.
import { redirect } from "@sveltejs/kit";
import { messageOf } from "#lib/errors/index.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { after } from "#lib/setup/steps.ts";
import { actions as security } from "../../(app)/settings/security/+page.server.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const read = await savedSetup(locals, cookies);
  if (!read.ok) return { added: false, next: "/setup", skip: "/home", error: messageOf(read.code) };
  // Skipping goes where saving would; home then reminds the member until a passkey exists or they hide the reminder.
  const skip = after({ ...read.saved, passkey: true });
  return { added: read.saved.passkey, next: after(read.saved), skip, error: null };
};

// Settings › Security's own start and add, run for this route; they read only the request, locals and cookies.
const start = security.start as unknown as Actions[string];
const add = security.add as unknown as Actions[string];

export const actions: Actions = {
  start,
  add: async (event) => {
    const result = await add(event);
    if (result === undefined || !("added" in result)) return result;
    const read = await savedSetup(event.locals, event.cookies);
    redirect(303, read.ok ? after(read.saved) : "/setup");
  },
};
