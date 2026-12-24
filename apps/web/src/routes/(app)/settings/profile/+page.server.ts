// GET and POST /settings/profile: the member's DID, handle, display name and description. Backend reads and writes their PDS record.
import type { RequestEvent } from "@sveltejs/kit";
import { AppError, messageOf } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import type { Actions } from "./$types";
import { saveProfileForm } from "#lib/server/profile-form.ts";
import { memberOf, shown } from "#lib/server/route.ts";

export const load = async ({ request, locals, cookies }: Pick<RequestEvent, "request" | "locals" | "cookies">) => {
  const member = memberOf(locals);
  try {
    const read = await services().accounts.profile(member.token, locals.deadline);
    if (!read.ok) return { profile: null, error: shown(read, cookies) };
    return { profile: only(read.profile, "did", "cid", "handle", "displayName", "description", "avatar"), error: null };
  } catch (cause) {
    // A failed read after an action must not replace the draft with Kit's error page; only backend unavailability is recoverable.
    if (request.method !== "POST" || !(cause instanceof AppError) || cause.code !== "service.unavailable") throw cause;
    return { profile: null, error: messageOf(cause.code) };
  }
};

export const actions = {
  default: (event: Pick<RequestEvent, "request" | "locals" | "cookies">) =>
    saveProfileForm(event, { nameRequired: false }),
} satisfies Actions;
