// GET and POST /setup/authenticator: an authenticator app as the member's way to confirm, through Settings › Security's
// own actions (lib/server/confirm-methods.ts). Once its code proves it, the member goes on to the next step left.
import { redirect } from "@sveltejs/kit";
import { authFinish, authStart } from "#lib/server/confirm-methods.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { after } from "#lib/setup/steps.ts";
import type { Actions } from "./$types";

export const actions = {
  start: authStart,
  finish: async (event) => {
    const result = await authFinish(event);
    if (result === undefined || !("authAdded" in result)) return result;
    const read = await savedSetup(event.locals, event.cookies);
    redirect(303, read.ok ? after(read.saved) : "/setup");
  },
} satisfies Actions;
