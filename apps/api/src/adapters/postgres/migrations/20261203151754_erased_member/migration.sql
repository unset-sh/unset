-- phase: expand
-- Accounts whose unset.sh account was deleted (domains/account/erasure.ts), so people search stops listing them while
-- their public profile record stays on their PDS and in the AppView's index. The one fact kept after an erasure: the
-- DID, which is public, and when. Personal data: purpose, honouring the deletion in search; deleted when the account
-- signs in to unset.sh again. No index beyond the key: search excludes by DID.
CREATE TABLE "app"."erased_member" (
	"did" types.did PRIMARY KEY,
	"erased_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
-- backend records an erasure, reads the list for people search, and deletes the row at the next sign-in.
GRANT SELECT (did, erased_at), INSERT (did) ON app.erased_member TO backend;
GRANT DELETE ON app.erased_member TO backend;
