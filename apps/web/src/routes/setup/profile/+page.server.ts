// GET and POST /setup/profile: Settings › Profile's own read and save, then the privacy page, the rest of this step.
import { redirect } from "@sveltejs/kit";
import { actions as profile } from "../../(app)/settings/profile/+page.server.ts";
import type { Actions } from "./$types";

export { load } from "../../(app)/settings/profile/+page.server.ts";

// Settings' own save, run for this route; it reads only the request, locals and cookies, which are the same here.
const save = profile.default as unknown as Actions[string];

export const actions: Actions = {
  default: async (event) => {
    const result = await save(event);
    if (result !== undefined && "saved" in result) redirect(303, "/setup/privacy");
    return result;
  },
};
