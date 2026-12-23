-- phase: expand
-- Uses up the deletion request a member's deletion begins with, in the transaction that records its start
-- (apps/api libs/postgres/erased-members.ts `begin`). A cancel deletes the same row, so one of the two finds it gone:
-- a cancelled request begins nothing, and one that has begun can no longer be cancelled. Security definer, as the owner:
-- `backend` records the start and cannot see `auth`. It names the request as it is kept, so it can take no other.
CREATE FUNCTION app.take_deletion_request(who text, request text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM auth.verification v USING auth.account a
   WHERE a."providerId" = 'atproto' AND a."accountId" = who
     AND v.identifier = 'account-delete-request:' || a."userId"::text AND v.value = request;
  RETURN FOUND;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.take_deletion_request(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.take_deletion_request(text, text) TO backend;
