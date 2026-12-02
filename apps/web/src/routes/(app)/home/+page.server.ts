// GET /home: for a member, what setup still asks of them (#lib/setup/steps.ts `reminder`). Home is open to visitors, so
// a backend that cannot answer leaves the card out rather than the page.
import { savedSetup } from "#lib/server/setup.ts";
import { reminder, steps } from "#lib/setup/steps.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  if (locals.member === undefined) return { reminder: null };
  const read = await savedSetup(locals, cookies).catch(() => null);
  return { reminder: read?.ok === true ? reminder(steps(read.saved)) : null };
};
