// GET and POST /setup/privacy: the privacy form of Settings › Privacy, then on to the next step the member has left.
import { redirect } from "@sveltejs/kit";
import { readAudience, saveAudience } from "#lib/server/audience-form.ts";
import { only } from "#lib/server/only.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { after } from "#lib/setup/steps.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const { audience } = await readAudience(event);
  const data = only(audience, "visibility", "lists", "listsError", "error");
  // A page nobody chose for yet starts at Only me, so a new member publishes by choosing who sees it.
  return audience.unchosen ? { ...data, visibility: "only-me" as const } : data;
};

export const actions = {
  visibility: async (event) => {
    const result = await saveAudience(event);
    if (!("saved" in result) || (result.unmoved > 0 && !result.finishing)) return result;
    const read = await savedSetup(event.locals, event.cookies);
    redirect(303, read.ok ? after(read.saved) : "/setup");
  },
} satisfies Actions;
