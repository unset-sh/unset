// Who is asking, for the error page (+error.svelte): a 404 or a failed load draws the root layout alone, without the
// app shell's data, and would otherwise show a signed-in member the visitor's bar and "Sign in". `hideCounts` is the
// member's Settings › Accessibility choice to leave the numbers off Notifications and Messages; a break taken on
// Home (`breakUntil`) hides them too while it runs.
import { accessOf } from "#lib/accessibility.ts";
import { breakUntil } from "#lib/focus/break.ts";
import { config } from "#lib/server/runtime.ts";
import { siteSharing } from "#lib/server/seo.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ locals, cookies }) => {
  const sharing = siteSharing(config);
  if (locals.member === undefined)
    return { sharing, ownActor: null, openedFor: null, hideCounts: false, breakUntil: null };
  const until = breakUntil(cookies.get("__Host-break") ?? null, Date.now());
  return {
    sharing,
    ownActor: locals.member.did,
    // The member this window was opened for, which its forms name (#lib/shell/opened-for.ts). Only a read of the whole
    // page runs this load again; the shell's, whose `ownActor` replaces the one above, also reruns alone.
    openedFor: locals.member.did,
    hideCounts: until !== null || accessOf(cookies.get("__Host-access")).hideCounts,
    breakUntil: until,
  };
};
