// GET and POST /settings/profile: the member's DID, handle, display name and description. Backend reads and writes their PDS record.
import { readProfileForm, saveProfileForm } from "#lib/server/profile-form.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = (event) => readProfileForm(event);

export const actions = {
  default: (event) => saveProfileForm(event, { nameRequired: false }),
} satisfies Actions;
