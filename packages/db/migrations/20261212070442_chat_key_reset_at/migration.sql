-- phase: expand
-- When the member last started a lost-everything chat key reset (domains/chat/account.ts ChatKeyResets), so the people
-- they chat with are told for a while after it, new chats included.
ALTER TABLE "app"."chat_account" ADD COLUMN "key_reset_at" timestamp with time zone;--> statement-breakpoint
GRANT SELECT (key_reset_at), UPDATE (key_reset_at) ON app.chat_account TO backend;
