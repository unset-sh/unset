-- phase: expand
-- The versions of the terms and the privacy notice the member last agreed to (the dates at the top of web's
-- lib/legal/*.md), and when: Better Auth additional fields set by PUT /me/legal and read with the session. Null: they
-- have never agreed. Nullable with no default, so adding them rewrites no row; existing members are asked at their
-- next sign-in. They go with auth.user when the account is deleted. backend_auth already writes auth.user (0006).
ALTER TABLE "auth"."user" ADD COLUMN "legalTerms" text;--> statement-breakpoint
ALTER TABLE "auth"."user" ADD COLUMN "legalPrivacy" text;--> statement-breakpoint
ALTER TABLE "auth"."user" ADD COLUMN "legalAcceptedAt" timestamp with time zone;