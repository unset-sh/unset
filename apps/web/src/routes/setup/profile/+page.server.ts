// GET and POST /setup/profile: the form of Settings › Profile, then the privacy page, the rest of this step.
import { redirect } from "@sveltejs/kit";
import { readProfileForm, saveProfileForm } from "#lib/server/profile-form.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = (event) => readProfileForm(event);

export const actions = {
  default: async (event) => {
    // The name is what this page asks for (Settings lets a member clear it).
    const result = await saveProfileForm(event, { nameRequired: true });
    if ("saved" in result) redirect(303, "/setup/privacy");
    return result;
  },
} satisfies Actions;
