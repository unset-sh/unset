// GET and POST /setup/privacy: Settings › Privacy's own read and save, then on to the next step the member has left.
import { redirect } from "@sveltejs/kit";
import { savedSetup } from "#lib/server/setup.ts";
import { after } from "#lib/setup/steps.ts";
import { actions as privacy } from "../../(app)/settings/privacy/+page.server.ts";
import type { Actions } from "./$types";

export { load } from "../../(app)/settings/privacy/+page.server.ts";

// Settings' own save, run for this route; it reads only the request, locals and cookies, which are the same here.
const save = privacy.visibility as unknown as Actions[string];

export const actions: Actions = {
  visibility: async (event) => {
    const result = await save(event);
    if (result === undefined || !("saved" in result) || result.unmoved > 0) return result;
    const read = await savedSetup(event.locals, event.cookies);
    redirect(303, read.ok ? after(read.saved) : "/setup");
  },
};
