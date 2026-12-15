-- phase: expand
-- A member's chat passkeys in unset.sh's Security settings (GET /me/chat/passkeys): when each last opened a sign-in.
-- The door writes it with the counter it already moves, and reads created_at and it for the list.
ALTER TABLE "door"."passkey" ADD COLUMN "last_used_at" timestamp with time zone;
--> statement-breakpoint
GRANT SELECT (created_at, last_used_at), UPDATE (last_used_at) ON door.passkey TO door;
