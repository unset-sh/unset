-- phase: expand
-- Whose account an erasure on record is about, so that its retry can tell that account from one signed up for since by
-- more than two times that two clocks wrote (apps/api libs/auth/user-erasure.ts). A row from before has none.
ALTER TABLE "app"."erasure_pending" ADD COLUMN "user_id" uuid;
--> statement-breakpoint
-- Written here, so that every API copy's records have it. `backend` cannot see `auth`, hence security definer. Asked
-- again, a deletion stays about the account it began with until that is gone. One queued as abandoned and then asked
-- for by its member is about the account they have.
CREATE FUNCTION app.erasure_about() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.kind = 'deletion' AND EXISTS (SELECT 1 FROM auth."user" u WHERE u.id = OLD.user_id) THEN
      NEW.user_id := OLD.user_id;
      RETURN NEW;
    END IF;
  END IF;
  SELECT a."userId" INTO NEW.user_id FROM auth.account a WHERE a."providerId" = 'atproto' AND a."accountId" = NEW.did;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.erasure_about() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER erasure_about BEFORE INSERT OR UPDATE OF kind ON app.erasure_pending
  FOR EACH ROW EXECUTE FUNCTION app.erasure_about();
--> statement-breakpoint
GRANT SELECT (user_id) ON app.erasure_pending TO backend;
