// GET /robots.txt, built per request from the API's list of members who opted into AI search (#lib/server/crawlers.ts).
// Crawlers re-read it about daily; five minutes of caching keeps a burst of them to one listing read. A list that
// cannot be read answers 503, which RFC 9309 section 2.3.1.4 (https://www.rfc-editor.org/rfc/rfc9309.html) tells a
// crawler to treat as "disallow everything", never a file that silently drops every member's choice.
import type { RequestHandler } from "./$types";
import { services } from "#lib/server/compose.ts";
import { listingCache } from "#lib/server/listing-cache.ts";
import { config } from "#lib/server/runtime.ts";
import { robots } from "#lib/server/crawlers.ts";

const TEXT = "text/plain; charset=utf-8";

export const GET: RequestHandler = async ({ locals }) => {
  if (config.SEARCH_LISTING !== "on") {
    return new Response(robots(config), { headers: { "content-type": TEXT, "cache-control": "public, max-age=300" } });
  }
  const members = await listingCache("ai-search", () =>
    services().accounts.listedMembers("ai-search", locals.deadline),
  ).catch(() => null);
  if (members === null) {
    return new Response("Unavailable\n", {
      status: 503,
      headers: { "content-type": TEXT, "cache-control": "no-store" },
    });
  }
  return new Response(robots(config, members), {
    headers: { "content-type": TEXT, "cache-control": "public, max-age=300" },
  });
};
