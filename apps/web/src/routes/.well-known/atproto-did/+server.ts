// The other half of the handle in unset's did:web document: this host's name leads to its DID (atproto.com/specs/handle,
// HTTPS method). The body is the DID alone, with nothing before or after it.
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals }) => {
  const { accounts, log } = services();
  const text = (body: string, status: number, cache: string) =>
    new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": cache } });
  try {
    const document = await accounts.serviceDidDocument(locals.deadline);
    if (document === null) return text("not found\n", 404, "no-store");
    const { id } = JSON.parse(document) as { readonly id: string };
    return text(id, 200, "public, max-age=300");
  } catch (error) {
    log.logError(error);
    return text("service.unavailable\n", 503, "no-store");
  }
};
