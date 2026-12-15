-- phase: contract
-- A session keeps the IP address it signed in from (an IPv4 address, or an IPv6 /64 as its prefix), which the session
-- sweep clears 30 days after the sign-in (adapters/auth/session-sweep.ts). The check is replaced whole, so the file is a
-- contract; the earlier release writes only '', which the new check still takes.
-- lock: auth.session holds one row per live sign-in, a scan of moments.
ALTER TABLE "auth"."session" DROP CONSTRAINT "session_ipAddress_check", ADD CONSTRAINT "session_ipAddress_check" CHECK ("ipAddress" IS NULL OR "ipAddress" = '' OR char_length("ipAddress") <= 39);
