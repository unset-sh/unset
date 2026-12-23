-- phase: expand
-- A known-abuse match whose report did not reach the moderators' service is reported again until it did. The package it
-- belongs to says so: `unreported` holds the account, sealed under the API's keys to the package's id, because `backend`
-- cannot open the package itself. It is null once the report was taken, and it goes with the package in any case.
-- Packages from before this have none, and are not reported again.
ALTER TABLE "evidence"."package" ADD COLUMN "unreported" types.sealed;--> statement-breakpoint
ALTER TABLE "evidence"."package" ADD COLUMN "report_next_at" timestamp with time zone DEFAULT now() + interval '5 minutes' NOT NULL;--> statement-breakpoint
ALTER TABLE "evidence"."package" ADD COLUMN "report_tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- `backend` still reads nothing of the package: its sealed text, its manifest, and what a reader or a court did with it.
GRANT INSERT (unreported), SELECT (id, created_at, unreported, report_next_at, report_tries),
  UPDATE (unreported, report_next_at, report_tries) ON evidence.package TO backend;
