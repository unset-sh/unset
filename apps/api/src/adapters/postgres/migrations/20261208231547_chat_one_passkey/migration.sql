-- phase: expand
-- Chat unlocks with the member's one unset.sh passkey (Alex 2026-12-08), beside the door's own chat passkeys:
-- - door.passkey.rp: `door` for the door's own passkey, as every row so far; `web` for an unset.sh passkey, whose
--   public key and counter stay with the API (auth.passkey), so the row keeps only the wrapped key.
-- - door.prf_salt: the member's PRF salt for that passkey, sealed (sealed-columns.json), given only to a chat page
--   holding a live sign-in, since an unset.sh page can ask the same passkey for any salt.
-- Personal data (pseudonymous): which chat localpart has a salt. Deleted with the member at erasure.
CREATE TABLE "door"."prf_salt" (
	"localpart" text PRIMARY KEY,
	"salt" types.sealed NOT NULL,
	CONSTRAINT "prf_salt_localpart_form" CHECK ("localpart" ~ '^[a-z0-9]{24}$')
);
--> statement-breakpoint
ALTER TABLE "door"."passkey" ADD COLUMN "rp" text DEFAULT 'door' NOT NULL;--> statement-breakpoint
ALTER TABLE "door"."passkey" ALTER COLUMN "public_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "door"."passkey" ADD CONSTRAINT "passkey_rp" CHECK ("rp" IN ('door', 'web') AND ("rp" = 'door') = ("public_key" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "door"."passkey" VALIDATE CONSTRAINT "passkey_rp";
--> statement-breakpoint
GRANT SELECT (rp), INSERT (rp) ON door.passkey TO door;
--> statement-breakpoint
-- A salt is drawn once and never rewritten; erasure deletes it.
GRANT SELECT, INSERT, DELETE ON door.prf_salt TO door;
