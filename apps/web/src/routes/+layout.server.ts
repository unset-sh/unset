// Who is asking, for the error page (+error.svelte): a 404 or a failed load draws the root layout alone, without the
// app shell's data, and would otherwise show a signed-in member the visitor's bar and "Sign in". `hideCounts` is the
// member's Settings › Accessibility choice to leave the numbers off Notifications and Messages; a break taken on
// Home (`breakUntil`) hides them too while it runs.
import { accessOf } from "#lib/accessibility.ts";
import { breakUntil } from "#lib/focus/break.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ locals, cookies }) => {
  if (locals.member === undefined) return { ownActor: null, hideCounts: false, breakUntil: null };
  const until = breakUntil(cookies.get("__Host-break") ?? null, Date.now());
  return {
    ownActor: locals.member.did,
    hideCounts: until !== null || accessOf(cookies.get("__Host-access")).hideCounts,
    breakUntil: until,
  };
};
