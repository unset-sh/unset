-- phase: expand
-- More ways to confirm a sensitive action besides a passkey (Alex, 2026-12-03): Better Auth's two-factor plugin
-- (better-auth 1.7.25) keeps an authenticator app's secret and the backup codes, both encrypted with Better Auth's
-- secret, one row per member, reached only by backend_auth. `twoFactorEnabled` is the plugin's own user field; it is
-- always true here so the plugin never swaps the caller's session (src/adapters/auth/better-auth.ts). `securityEmail`
-- is the address the member chose for confirmation codes and `securityEmailVerifiedAt` when they proved it; both null
-- until then. All of it goes with auth.user when the account is deleted. backend_auth already writes auth.user (0006).
CREATE TABLE "auth"."twoFactor" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"secret" text NOT NULL,
	"backupCodes" text NOT NULL,
	"userId" uuid NOT NULL CONSTRAINT "twoFactor_userId_key" UNIQUE,
	"verified" boolean DEFAULT true NOT NULL,
	"failedVerificationCount" integer DEFAULT 0 NOT NULL,
	"lockedUntil" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "auth"."user" ADD COLUMN "twoFactorEnabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "auth"."user" ADD COLUMN "securityEmail" text;--> statement-breakpoint
ALTER TABLE "auth"."user" ADD COLUMN "securityEmailVerifiedAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."twoFactor" ADD CONSTRAINT "twoFactor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."user" ADD CONSTRAINT "user_twoFactorEnabled_check" CHECK ("twoFactorEnabled") NOT VALID;--> statement-breakpoint
ALTER TABLE "auth"."user" VALIDATE CONSTRAINT "user_twoFactorEnabled_check";--> statement-breakpoint
ALTER TABLE "auth"."user" ADD CONSTRAINT "user_securityEmail_check" CHECK (char_length("securityEmail") BETWEEN 3 AND 254) NOT VALID;--> statement-breakpoint
ALTER TABLE "auth"."user" VALIDATE CONSTRAINT "user_securityEmail_check";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON auth."twoFactor" TO backend_auth;
