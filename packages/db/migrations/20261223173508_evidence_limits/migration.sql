-- phase: contract
-- What a reader may do to an evidence package, checked under the row's lock and by the clock after the wait for it:
--   a hold is only ever made longer, to a date that is still to come. Ending one early is not offered;
--   a package under a hold is not dismissed;
--   one past its time is neither held nor read again, also while it waits for the sweep.
-- The line in the log names what happened, and ends in `_attempt` when nothing did. A line from before this file has the
-- same word for both. Contract, as the constraint on those words is replaced; the release before writes none of the new
-- ones, and no process calls these functions but the sweep.
-- lock: the log has one line for each time someone handled a package, so checking them takes no time
ALTER TABLE "evidence"."access" DROP CONSTRAINT "access_action", ADD CONSTRAINT "access_action" CHECK ("action" IN ('open', 'notified', 'held', 'dismissed', 'destroyed', 'notify_attempt', 'hold_attempt', 'dismiss_attempt'));
--> statement-breakpoint
-- Whether a hold stands, and whether the time to keep a package is over: 21 days from the notification and no hold.
CREATE FUNCTION evidence.is_held(p evidence.package) RETURNS boolean
  LANGUAGE sql SET search_path = '' AS $$
    SELECT coalesce(p.held_until > pg_catalog.clock_timestamp(), false);
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.is_over(p evidence.package) RETURNS boolean
  LANGUAGE sql SET search_path = '' AS $$
    SELECT coalesce(p.notified_at <= pg_catalog.clock_timestamp() - interval '21 days', false) AND NOT evidence.is_held(p);
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION evidence.is_held(evidence.package), evidence.is_over(evidence.package) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION evidence.expire() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    gone uuid;
    count integer := 0;
  BEGIN
    FOR gone IN
      DELETE FROM evidence.package p WHERE evidence.is_over(p) RETURNING p.id
    LOOP
      PERFORM evidence.log(gone, 'retention', 'past 21 days from the police notification', 'destroyed');
      count := count + 1;
    END LOOP;
    RETURN count;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION evidence.read(line bigint) RETURNS TABLE (sealed text, manifest jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    asked evidence.access;
    p evidence.package;
  BEGIN
    SELECT * INTO asked FROM evidence.access a
     WHERE a.id = line AND a.action = 'open' AND a.who = session_user
       AND a.at > pg_catalog.clock_timestamp() - interval '10 minutes';
    IF NOT FOUND OR asked.asked_in IS NULL THEN
      RAISE EXCEPTION 'no line of yours from the last 10 minutes: ask with evidence.ask first'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- A line of this very transaction is visible too, one inside a savepoint included, and could still be rolled back.
    IF asked.asked_in = pg_catalog.pg_current_xact_id() THEN
      RAISE EXCEPTION 'commit evidence.ask before reading' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO p FROM evidence.package k WHERE k.id = asked.package_id FOR SHARE;
    IF FOUND AND NOT evidence.is_over(p) THEN
      RETURN QUERY SELECT p.sealed, p.manifest;
    END IF;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION evidence.mark_notified(target uuid, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    p evidence.package;
    may boolean;
  BEGIN
    SELECT * INTO p FROM evidence.package k WHERE k.id = target FOR UPDATE;
    may := FOUND AND p.notified_at IS NULL;
    IF may THEN
      UPDATE evidence.package SET notified_at = pg_catalog.clock_timestamp() WHERE id = target;
    END IF;
    PERFORM evidence.note(target, reason, CASE WHEN may THEN 'notified' ELSE 'notify_attempt' END);
    RETURN may;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION evidence.hold(target uuid, until timestamptz, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    p evidence.package;
    may boolean;
  BEGIN
    SELECT * INTO p FROM evidence.package k WHERE k.id = target FOR UPDATE;
    -- A date, still to come and later than the one that stands. Without one (null) the answer is no.
    may := FOUND AND NOT evidence.is_over(p)
      AND coalesce(pg_catalog.isfinite(until) AND until > pg_catalog.clock_timestamp(), false)
      AND (p.held_until IS NULL OR until > p.held_until);
    IF may THEN
      UPDATE evidence.package SET held_until = until WHERE id = target;
    END IF;
    PERFORM evidence.note(target, reason, CASE WHEN may THEN 'held' ELSE 'hold_attempt' END);
    RETURN may;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION evidence.dismiss(target uuid, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    p evidence.package;
    may boolean;
  BEGIN
    SELECT * INTO p FROM evidence.package k WHERE k.id = target FOR UPDATE;
    may := FOUND AND p.notified_at IS NULL AND NOT evidence.is_held(p);
    IF may THEN
      DELETE FROM evidence.package WHERE id = target;
    END IF;
    PERFORM evidence.note(target, reason, CASE WHEN may THEN 'dismissed' ELSE 'dismiss_attempt' END);
    RETURN may;
  END
  $$;
