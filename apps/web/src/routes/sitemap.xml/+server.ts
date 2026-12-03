// GET /sitemap.xml, built per request from the API's list of members who let search engines list their page
// (#lib/server/crawlers.ts), cached five minutes like robots.txt. A list that cannot be read answers 503 rather than a
// sitemap that leaves every member out.
import type { RequestHandler } from "./$types";
import { services } from "#lib/server/compose.ts";
import { listingCache } from "#lib/server/listing-cache.ts";
import { config } from "#lib/server/runtime.ts";
import { sitemap } from "#lib/server/crawlers.ts";

const XML = "application/xml; charset=utf-8";

export const GET: RequestHandler = async ({ locals }) => {
  if (config.SEARCH_LISTING !== "on") {
    return new Response(sitemap(config), { headers: { "content-type": XML, "cache-control": "public, max-age=300" } });
  }
  const members = await listingCache("search-engines", () =>
    services().accounts.listedMembers("search-engines", locals.deadline),
  ).catch(() => null);
  if (members === null) {
    return new Response("Unavailable\n", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return new Response(sitemap(config, members), {
    headers: { "content-type": XML, "cache-control": "public, max-age=300" },
  });
};
