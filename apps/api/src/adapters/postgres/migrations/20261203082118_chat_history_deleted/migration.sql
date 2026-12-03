-- phase: expand
-- The last "Delete chat history": the door's key copy save is refused for an unset.sh session that started before it.
ALTER TABLE "app"."chat_account" ADD COLUMN "history_deleted_at" timestamp with time zone;
--> statement-breakpoint
GRANT SELECT (history_deleted_at), UPDATE (history_deleted_at) ON app.chat_account TO backend;
