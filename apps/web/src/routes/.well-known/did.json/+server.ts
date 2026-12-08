// unset's did:web document (atproto.com/specs/did#did-web): a group host reads it to check an admission unset signed.
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals }) => {
  const { accounts, log } = services();
  try {
    const document = await accounts.serviceDidDocument(locals.deadline);
    if (document === null)
      return new Response("not found\n", { status: 404, headers: { "cache-control": "no-store" } });
    return new Response(document, {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=300" },
    });
  } catch (error) {
    log.logError(error);
    return new Response("service.unavailable\n", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
};
