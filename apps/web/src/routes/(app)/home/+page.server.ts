// GET /home: for a member, what setup still asks of them (#lib/setup/steps.ts `reminder`) and their profile, which names
// their page card. Home is open to visitors, so a backend that cannot answer leaves that part out rather than the page.
import { savedSetup } from "#lib/server/setup.ts";
import { services } from "#lib/server/compose.ts";
import { reminder, steps } from "#lib/setup/steps.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  if (locals.member === undefined) return { reminder: null, profile: null };
  const [read, own] = await Promise.all([
    savedSetup(locals, cookies).catch(() => null),
    services()
      .accounts.profile(locals.member.token, locals.deadline)
      .catch(() => null),
  ]);
  return {
    reminder: read?.ok === true ? reminder(steps(read.saved)) : null,
    profile: own?.ok === true ? own.profile : null,
  };
};
