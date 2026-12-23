// GET /api/auth/oauth2/authorize: the authorization server's answer, as the signed-in member or as a visitor. It sends
// the browser on: to /connect to sign in or answer, or back to the agent with the member's answer.
import { error, redirect } from "@sveltejs/kit";
import { returnAddress } from "#lib/agents/request.ts";
import { ERROR_CODES, type ErrorCode } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
import type { RequestHandler } from "./$types";

const refuse = (code: ErrorCode): never => error(ERROR_CODES[code].status, code);

export const GET: RequestHandler = async ({ url, locals }) => {
  const answer = await services().accounts.agentAuthorize(locals.member?.token, locals.deadline, url.search);
  if (!answer.ok) return refuse(answer.code);
  const { location } = answer;
  if (!URL.canParse(location, config.ORIGIN)) return refuse("agents.expired");
  const target = new URL(location, config.ORIGIN);
  if (target.origin === config.ORIGIN) {
    // Of this site only /connect: the server's own error page is not served here.
    if (target.pathname !== "/connect") return refuse("agents.expired");
    redirect(302, `/connect${target.search}`);
  }
  // The server matched the address to those the agent registered; the browser also goes only where /connect sends it.
  const back = returnAddress(location);
  if (back === null) return refuse("agents.expired");
  redirect(302, back, { external: true });
};
