// GET /robots.txt, built from the API's list of members who opted into AI search, cached five minutes. A list that
// cannot be read answers 503, which crawlers treat as "disallow everything" (RFC 9309 section 2.3.1.4).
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
