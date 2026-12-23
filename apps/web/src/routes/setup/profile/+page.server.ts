// GET and POST /setup/profile: Settings › Profile's own read and save, then the privacy page, the rest of this step.
import { fail, redirect } from "@sveltejs/kit";
import { openedProfile } from "#lib/server/opened-profile.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import { actions as profile } from "../../(app)/settings/profile/+page.server.ts";
import type { Actions } from "./$types";

export { load } from "../../(app)/settings/profile/+page.server.ts";

// Settings' own save, run for this route; it reads only the request, locals and cookies, which are the same here.
const save = profile.default;

export const actions = {
  default: async (event) => {
    // The name is what this page asks for, so spaces alone are not one (Settings lets a member clear it).
    const form = await event.request.clone().formData();
    const name = single(form, "displayName");
    if (name !== null && name.trim() === "") {
      const description = single(form, "description");
      return fail(400, {
        error: "Enter a display name.",
        field: "displayName" as const,
        values: { displayName: name, ...(description === null ? {} : { description }) },
        opened: openedProfile(form),
      });
    }
    const result = await save(event);
    if (result !== undefined && "saved" in result) redirect(303, "/setup/privacy");
    return result;
  },
} satisfies Actions;
