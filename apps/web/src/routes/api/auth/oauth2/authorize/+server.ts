// GET /api/auth/oauth2/authorize: the authorization server's answer, as the signed-in member or as a visitor. It sends
// the browser on: to /connect to sign in or answer, or back to the agent once the member has allowed it.
import { error, redirect } from "@sveltejs/kit";
import { ERROR_CODES } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ url, locals }) => {
  const answer = await services().accounts.agentAuthorize(locals.member?.token, locals.deadline, url.search);
  if (!answer.ok) error(ERROR_CODES[answer.code].status, answer.code);
  redirect(302, answer.location);
};
