// GET and POST /setup/profile: Settings › Profile's own read and save, then the privacy page, the rest of this step.
import { redirect } from "@sveltejs/kit";
import { saveProfileForm } from "#lib/server/profile-form.ts";
import type { Actions } from "./$types";

export { load } from "../../(app)/settings/profile/+page.server.ts";

export const actions = {
  default: async (event) => {
    // The name is what this page asks for (Settings lets a member clear it).
    const result = await saveProfileForm(event, { nameRequired: true });
    if ("saved" in result) redirect(303, "/setup/privacy");
    return result;
  },
} satisfies Actions;
