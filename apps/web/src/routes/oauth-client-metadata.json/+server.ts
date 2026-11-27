// Authorization servers fetch this without browser cookies or a Pangolin session (atproto.com/specs/oauth).
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals }) => {
  const { accounts, log } = services();
  try {
    return new Response(await accounts.oauthClientMetadata(locals.deadline), {
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch (error) {
    log.logError(error);
    return new Response("service.unavailable\n", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
};
