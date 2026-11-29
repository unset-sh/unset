// What the app shell offers this caller (#lib/shell/nav.ts). It reads no cookie itself: `locals.member` is what the
// gate (hooks.server.ts) found for this route's policy, and every page in the shell reads the session.
import { shellFor } from "#lib/shell/nav.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ locals }) => ({
  shell: shellFor(locals.member !== undefined),
  ownPage: locals.member === undefined ? null : `/me/@${locals.member.did}`,
});
