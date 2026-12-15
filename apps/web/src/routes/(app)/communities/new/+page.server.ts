// GET and POST /communities/new: start a community, with the member as its founder. A plain form, so it works with no
// script; the API founds it on unset's group host (apps/api modules/communities).
import { error, fail, redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import { joinPolicyOf } from "../join-policy.ts";
import type { Actions, PageServerLoad } from "./$types";

const graphemes = (text: string): number => [...new Intl.Segmenter().segment(text)].length;
const NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** What follows the address in the handle, shown as they type; null while the host cannot say. */
export const load: PageServerLoad = async ({ locals }) => {
  const read = await services().accounts.communityHandleDomain(locals.deadline);
  return { handleDomain: read.ok ? read.domain : null };
};

export const actions = {
  default: async ({ request, locals, cookies }) => {
    const member = locals.member;
    if (member === undefined) error(401, "login.session_ended");
    const form = await request.formData();
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value : "";
    };
    const name = text("name").trim().toLowerCase();
    const displayName = text("displayName").trim();
    const description = text("description").trim();
    const joinPolicy = joinPolicyOf(form.get("joinPolicy") ?? "open");
    const values = { name, displayName, description, joinPolicy: joinPolicy ?? "open" };
    if (!NAME.test(name))
      return fail(400, { values, error: "Use letters, numbers and hyphens for the address, up to 63." });
    if (displayName === "" || graphemes(displayName) > 64)
      return fail(400, { values, error: "Give it a name of up to 64 characters." });
    if (graphemes(description) > 300) return fail(400, { values, error: "Keep the description under 300 characters." });
    if (joinPolicy === null) return fail(400, { values, error: "Choose how people join." });
    const made = await services().accounts.foundCommunity(
      member.token,
      { name, displayName, ...(description === "" ? {} : { description }), joinPolicy },
      locals.deadline,
    );
    if (!made.ok) {
      const code = refusalCode(made, cookies);
      return fail(ERROR_CODES[code].status, { values, error: messageOf(code) });
    }
    redirect(303, resolve("/(app)/communities/[actor=actor]", { actor: made.handle }));
  },
} satisfies Actions;
