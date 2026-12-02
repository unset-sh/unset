// GET /setup/continue: where a sign-in lands. A member with a step they cannot skip left sees the roadmap; everyone
// else goes home, where a card reminds them of a passkey or Messages left to do. A read that fails shows the roadmap, which says so.
import { redirect } from "@sveltejs/kit";
import { savedSetup } from "#lib/server/setup.ts";
import { requiredLeft, steps } from "#lib/setup/steps.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, cookies }) => {
  const read = await savedSetup(locals, cookies);
  redirect(303, read.ok && !requiredLeft(steps(read.saved)) ? "/home" : "/setup");
};
