// Who is asking, for the error page (+error.svelte): a 404 or a failed load draws the root layout alone, without the
// app shell's data, and would otherwise show a signed-in member the visitor's bar and "Sign in". `hideCounts` is the
// member's Settings › Accessibility choice to leave the numbers off Notifications and Messages.
import { accessOf } from "#lib/accessibility.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ locals, cookies }) => ({
  ownActor: locals.member?.did ?? null,
  hideCounts: locals.member !== undefined && accessOf(cookies.get("__Host-access")).hideCounts,
});
