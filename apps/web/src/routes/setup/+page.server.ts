// GET /setup: the roadmap. Every step's state comes from what the member saved (#lib/setup/steps.ts), so leaving and
// coming back resumes at the first required step left.
import { messageOf } from "#lib/errors/index.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { nextStep, steps } from "#lib/setup/steps.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const read = await savedSetup(locals, cookies);
  if (!read.ok) return { steps: null, next: null, error: messageOf(read.code) };
  const list = steps(read.saved);
  return { steps: list, next: nextStep(list), error: null };
};
