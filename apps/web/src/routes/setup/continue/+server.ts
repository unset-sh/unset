// GET /setup/continue: where a sign-in lands. A member with a step they cannot skip left sees the roadmap; everyone
// else goes back to the page that sent them to sign in, or home, where a card reminds them of a passkey or Messages
// left to do. A read that fails shows the roadmap, which says so.
import { redirect } from "@sveltejs/kit";
import { savedSetup } from "#lib/server/setup.ts";
import { cookieValue, dropCookie } from "#lib/server/sign-in/cookies.ts";
import { requiredLeft, steps } from "#lib/setup/steps.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, cookies, request }) => {
  const read = await savedSetup(locals, cookies);
  if (!read.ok || requiredLeft(steps(read.saved))) redirect(303, "/setup");
  const next = cookieValue(request.headers.get("cookie"), "next");
  dropCookie(cookies, "next");
  redirect(303, next ?? "/home");
};
