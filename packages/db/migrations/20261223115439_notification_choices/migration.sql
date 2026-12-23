-- phase: expand
-- Which senders a member hides or keeps off the bell, as last read from the record in their private space
-- (apps/api modules/preferences/notification-settings), and what they hid here since. Personal data: whose choices they
-- are, and the plugins and communities they name. It goes with the account. An older image neither writes nor reads a
-- row and keeps its own copy, so while both run a sender hidden through one of them may still be told by the other.
CREATE TABLE "app"."notification_choices" (
	"user_id" uuid PRIMARY KEY,
	"choices" jsonb,
	"muted" text[] DEFAULT '{}'::text[] NOT NULL,
	"muted_by" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"hides" bigint DEFAULT 0 NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"read_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	CONSTRAINT "notification_choices_object" CHECK (jsonb_typeof("choices") = 'object'),
	CONSTRAINT "notification_choices_muted" CHECK (cardinality("muted") <= 500),
	CONSTRAINT "notification_choices_muted_by" CHECK (cardinality("muted_by") = cardinality("muted"))
);
--> statement-breakpoint
-- backend keeps the row and deletes it with the account; it never moves one to another member.
GRANT SELECT, INSERT, DELETE, UPDATE (choices, muted, muted_by, hides, version, read_at, failed_at) ON app.notification_choices TO backend;
