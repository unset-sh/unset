// GET and POST /settings/blocked: the accounts the member blocked and muted, read from their private space, with a
// plain form to unblock or unmute each. A session that has ended sends the member to sign in again.
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import type { Accounts } from "#lib/server/backend/accounts.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

type Hidden = Extract<Awaited<ReturnType<Accounts["hidden"]>>, { ok: true }>["blocked"][number];
const nameOf = (person: Hidden) => only(person, "did", "handle", "lastHandle", "displayName");

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const read = await services().accounts.hidden(memberOf(locals).token, locals.deadline);
  if (read.ok) return { blocked: read.blocked.map(nameOf), muted: read.muted.map(nameOf) };
  const code = refusalCode(read, cookies);
  error(ERROR_CODES[code].status, code);
};

export const actions = {
  /** Unblocks or unmutes one account; the page reads the lists again. */
  lift: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const did = form.get("did");
    const which = form.get("which");
    const name = form.get("name");
    if (typeof did !== "string" || !did.startsWith("did:") || (which !== "block" && which !== "mute"))
      return fail(400, { error: messageOf("http.bad_request") });
    const done = await services().accounts.setSafety(member.token, did, which, false, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code) });
    }
    const who = typeof name === "string" && name !== "" ? name.slice(0, 200) : "That account";
    return { lifted: `${who} is ${which === "block" ? "unblocked" : "unmuted"}.` };
  },
} satisfies Actions;
