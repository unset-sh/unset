-- phase: expand
-- Chat setup's state for unset.sh's reminders (chat figma-gap §3, GET /me/chat/setup): what the door last reported
-- (POST /chat-door/setup), `key_saved` after a vault is written and `needs_attention` for a setup no browser can
-- finish. `ready` is not stored: it is `key_saved` with door_passkey. Pseudonymous, not secret; it goes with the row.
ALTER TABLE "app"."chat_account" ADD COLUMN "chat_setup" text DEFAULT 'not_started' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."chat_account" ADD CONSTRAINT "chat_account_setup" CHECK ("chat_setup" IN ('not_started', 'key_saved', 'needs_attention')) NOT VALID;--> statement-breakpoint
ALTER TABLE "app"."chat_account" VALIDATE CONSTRAINT "chat_account_setup";
--> statement-breakpoint
GRANT SELECT (chat_setup), UPDATE (chat_setup) ON app.chat_account TO backend;
