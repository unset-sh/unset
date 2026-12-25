// GET and POST /setup/passkey: the member's first passkey, added as in Settings › Security. Once the API has verified
// and kept it, the page says so and offers the next step left.
import { messageOf } from "#lib/errors/index.ts";
import { addPasskey, startPasskey } from "#lib/server/passkey-form.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { after } from "#lib/setup/steps.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const read = await savedSetup(locals, cookies);
  if (!read.ok) return { added: false, next: "/setup", skip: "/home", error: messageOf(read.code) };
  // Skipping goes where saving would; home then reminds the member until a passkey exists or they hide the reminder.
  const skip = after({ ...read.saved, passkey: true });
  return { added: read.saved.passkey, next: after(read.saved), skip, error: null };
};

export const actions = { start: startPasskey, add: addPasskey } satisfies Actions;
