// Who is asking, for the error page (+error.svelte): a 404 or a failed load draws the root layout alone, without the
// app shell's data, and would otherwise show a signed-in member the visitor's bar and "Sign in".
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ locals }) => ({ ownActor: locals.member?.did ?? null });
