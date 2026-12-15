-- phase: contract
-- A plugin's notice (reason 'plugin') keeps the plugin's own text, and only it has any (Alex, 2026-12-08). The reason
-- check is replaced whole, so the file is a contract; every row the earlier release writes passes both checks, and it
-- reads a 'plugin' row as an unknown reason and leaves it out.
ALTER TABLE "app"."notification" ADD COLUMN "text" text;--> statement-breakpoint
ALTER TABLE "app"."notification" ADD CONSTRAINT "notification_text" CHECK (("reason" = 'plugin') = ("text" IS NOT NULL) AND ("text" IS NULL OR length("text") BETWEEN 1 AND 1400));--> statement-breakpoint
ALTER TABLE "app"."notification" DROP CONSTRAINT "notification_reason", ADD CONSTRAINT "notification_reason" CHECK ("reason" IN ('sign_in', 'follow_request', 'friend_request', 'follow_accepted', 'friend_accepted', 'follow_ended', 'friend_ended', 'follower_removed', 'chat_key_reset', 'chat_history_deleted', 'new_follower', 'plugin'));--> statement-breakpoint
GRANT SELECT (text), INSERT (text) ON app.notification TO backend;
