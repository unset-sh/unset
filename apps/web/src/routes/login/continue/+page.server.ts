// GET /login/continue, from the old app's page of that name (Undefined6799/unset at 60228f5): Chromium applies the
// CSP's form-action to a form's redirects, so POST /login answers 303 here and this page moves on with a meta refresh,
// a new navigation. The target is the one this browser's own POST stored, checked again.
import { back, storedTarget } from "#lib/server/sign-in/sign-in.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ request, setHeaders }) => {
  // The group is public, which does not itself mark a 200 private. This page names the member's own server.
  setHeaders({ "cache-control": "private, no-store", vary: "Cookie" });
  const target = storedTarget(request);
  if (target === null) back("login.expired");
  return { target, host: new URL(target).host };
};
