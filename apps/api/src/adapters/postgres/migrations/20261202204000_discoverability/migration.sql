-- phase: expand
-- A member's "Search and AI" choices (Undefined6799/unset ADR 0062, rewritten for this API): may search engines list
-- their public page, may the named AI search crawlers show it, and an optional title (1 to 70 code points) and
-- description (1 to 200) for search results, one line each. App-owned, not a PDS record: it is how unset.sh serves the
-- page to crawlers, and the override must not be public before the member opts in. No row means all off, and saving
-- all off deletes the row, so the table holds only members who chose something. Keyed by DID, as app.chat_account is;
-- there is no member table to cascade from, so a later member erasure has to delete this row itself. Personal data:
-- purpose, how the member's own public page is served to crawlers; basis, the member's choice, withdrawn by turning it
-- off. The control-character check is a backstop (its reach depends on the database's locale); the API refuses every
-- Unicode control character before it writes. No index beyond the key: robots.txt and the sitemap read every opted-in
-- row, which a scan of this small table serves.
CREATE TABLE "app"."discoverability" (
	"did" types.did PRIMARY KEY,
	"search_engines" boolean NOT NULL,
	"ai_search" boolean NOT NULL,
	"search_title" text,
	"search_description" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "discoverability_title" CHECK ("search_title" IS NULL OR (char_length("search_title") BETWEEN 1 AND 70 AND "search_title" !~ '[[:cntrl:]]')),
	CONSTRAINT "discoverability_description" CHECK ("search_description" IS NULL OR (char_length("search_description") BETWEEN 1 AND 200 AND "search_description" !~ '[[:cntrl:]]'))
);

--> statement-breakpoint
-- backend reads and saves a member's choices, deletes the row when all are off, and lists the opted-in members for
-- robots.txt and the sitemap. Column lists, so a later column is not granted by default.
GRANT SELECT (did, search_engines, ai_search, search_title, search_description, updated_at),
  INSERT (did, search_engines, ai_search, search_title, search_description, updated_at),
  UPDATE (search_engines, ai_search, search_title, search_description, updated_at) ON app.discoverability TO backend;
GRANT DELETE ON app.discoverability TO backend;
