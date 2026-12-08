// GET and POST /setup/privacy: Settings › Privacy's own read and save, then on to the next step the member has left.
import { redirect } from "@sveltejs/kit";
import { savedSetup } from "#lib/server/setup.ts";
import { after } from "#lib/setup/steps.ts";
import { actions as privacy, load as settings } from "../../(app)/settings/privacy/+page.server.ts";
import type { Actions, PageServerLoad } from "./$types";

// A page nobody chose for yet starts at Only me, so a new member publishes by choosing who sees it.
export const load: PageServerLoad = async (event) => {
  const data = await settings(event as unknown as Parameters<typeof settings>[0]);
  return data?.["unchosen"] === true ? { ...data, visibility: "only-me" as const } : data;
};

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
