// GET /setup/continue: where a sign-in lands. A member with a required setup step left sees the roadmap; everyone else
// goes home. A read that fails shows the roadmap, which says so.
import { redirect } from "@sveltejs/kit";
import { savedSetup } from "#lib/server/setup.ts";
import { nextStep, steps } from "#lib/setup/steps.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, cookies }) => {
  const read = await savedSetup(locals, cookies);
  redirect(303, read.ok && nextStep(steps(read.saved)) === null ? "/home" : "/setup");
};
