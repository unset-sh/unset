-- phase: expand
-- Whether the browser has used the session, so the answer that brought it is there (libs/auth/sign-in-attempts.ts).
-- The sessions there are count as used.
ALTER TABLE "auth"."session" ADD COLUMN "arrived" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "auth"."session" ALTER COLUMN "arrived" SET DEFAULT false;
