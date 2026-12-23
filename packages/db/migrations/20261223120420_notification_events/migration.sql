-- phase: expand
-- The events a member was told of, so one delivered again is no second notice (apps/api libs/postgres/
-- notification-store.ts). Personal data: whose notices they are, the member or community each is about, and when. The
-- sender's own key for the event is kept only as a digest. A row goes after 30 days, with the account, and with the
-- account it is about. An older image writes no row, so an event it told of can be told once more.
CREATE TABLE "app"."notification_event" (
	"user_id" uuid,
	"event" text,
	"reason" text NOT NULL,
	"about" types.did,
	"notification_id" uuid,
	"withdrawn" boolean DEFAULT false NOT NULL,
	"handled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_event_pkey" PRIMARY KEY("user_id","event"),
	CONSTRAINT "notification_event_digest" CHECK (length("event") = 43)
);
--> statement-breakpoint
-- backend never changes whose event a row is, or which.
GRANT SELECT, INSERT, DELETE, UPDATE (notification_id, withdrawn) ON app.notification_event TO backend;
