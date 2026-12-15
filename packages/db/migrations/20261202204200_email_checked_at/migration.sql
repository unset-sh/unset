-- phase: expand
-- When the member's PDS last said whether their email is confirmed, the answer itself being Better Auth's
-- `emailVerified` beside it (src/domains/identity/email.ts; Better Auth additional field `emailCheckedAt`). Null: the PDS
-- has never answered, so `emailVerified` (false at sign-up) means nothing yet. The address is never stored; `email`
-- keeps the placeholder 0007 enforces. Nullable with no default, so adding it rewrites no row; existing members start
-- as never answered. backend_auth already writes auth.user (0006).
ALTER TABLE "auth"."user" ADD COLUMN "emailCheckedAt" timestamp with time zone;
