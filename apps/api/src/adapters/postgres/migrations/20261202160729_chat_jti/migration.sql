-- phase: expand
-- The jtis of the chat door's signed lookups (the contact and the public name behind a chat id), so the API accepts
-- each envelope once (packages/chat-envelope leaves single use to the receiver). A row only has to outlive its
-- envelope, at most 65 s; each burn deletes the rows past that, so the table stays small with no sweeper. No
-- personal data: a jti is 16 random bytes.
CREATE TABLE "app"."chat_jti" (
	"jti" text PRIMARY KEY,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chat_jti_form" CHECK ("jti" ~ '^[A-Za-z0-9_-]{16,64}$')
);
--> statement-breakpoint
-- query: src/adapters/postgres/chat-jti-store.ts
-- why: speed
CREATE INDEX "chat_jti_expires" ON "app"."chat_jti" ("expires_at");
--> statement-breakpoint
-- backend records a jti and deletes expired ones; it never updates a row.
GRANT SELECT (jti, expires_at), INSERT (jti, expires_at), DELETE ON app.chat_jti TO backend;
