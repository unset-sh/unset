-- phase: expand
-- Who may work on one thing now, for work that calls other servers and so must not hold a database connection
-- (apps/api work-lease.ts). Personal data: `key` is usually a member's DID; the row goes an hour or more after its last
-- use, when other work ends. Nothing else about the work is kept.
CREATE TABLE "app"."work_lease" (
	"namespace" integer,
	"key" text,
	"holder" uuid NOT NULL,
	"generation" bigint GENERATED ALWAYS AS IDENTITY (sequence name "app"."work_lease_generation_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "work_lease_key" PRIMARY KEY("namespace","key")
);
--> statement-breakpoint
-- query: src/libs/postgres/work-lease.ts:finish
-- why: speed
CREATE INDEX "work_lease_expires" ON "app"."work_lease" ("expires_at");
--> statement-breakpoint
-- backend alone takes, renews, ends and clears leases. It cannot choose a generation: the identity column refuses that.
GRANT SELECT, INSERT (namespace, key, holder, expires_at), UPDATE (holder, generation, expires_at), DELETE
  ON app.work_lease TO backend;
