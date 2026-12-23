-- phase: expand
-- The browser a session was made for, until its first use there (libs/auth/sign-in-attempts.ts `arrive`). A session no
-- browser has used yet and that names none is refused at that use, and its member signs in once more.
ALTER TABLE "auth"."session" ADD COLUMN "browser" text;
