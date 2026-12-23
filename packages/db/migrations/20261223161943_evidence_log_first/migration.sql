-- phase: expand
-- An evidence package is read in two steps, so that no one reads one without a line in the log. `evidence.ask` writes the
-- line and answers its number; `evidence.read` gives the package only for a line that another transaction committed, that
-- the same login wrote, and that is at most 10 minutes old. A rollback takes the line back, and then nothing can be read
-- for it. A line counts for every read in its 10 minutes: it says who could read the package, not how many times.
-- `who` is the login of the session (`session_user`), which `SET ROLE` does not change, so each person who answers a
-- police request needs a login of their own. Marking, holding and dismissing take the name from there as well; each
-- writes its line in the transaction of the change, so a rollback takes back both.
-- The owner of the schema and a superuser are not bound by this: they can read the table, change the log and replace
-- these functions. The packages stay sealed to a key that is not on the server.
ALTER TABLE "evidence"."access" ADD COLUMN "asked_in" xid8;
--> statement-breakpoint
CREATE FUNCTION evidence.note(package uuid, reason text, action text) RETURNS bigint
  LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
    INSERT INTO evidence.access (package_id, at, who, reason, action, asked_in)
    VALUES (package, pg_catalog.clock_timestamp(), session_user, reason, action, pg_catalog.pg_current_xact_id())
    RETURNING id;
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.ask(target uuid, reason text) RETURNS bigint
  LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
    SELECT evidence.note(target, reason, 'open');
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.read(line bigint) RETURNS TABLE (sealed text, manifest jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    asked evidence.access;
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
    RETURN QUERY SELECT p.sealed, p.manifest FROM evidence.package p
      WHERE p.id = asked.package_id
        AND NOT coalesce(p.notified_at <= pg_catalog.clock_timestamp() - interval '21 days'
                         AND (p.held_until IS NULL OR p.held_until <= pg_catalog.clock_timestamp()), false);
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.mark_notified(target uuid, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM evidence.note(target, reason, 'notified');
    UPDATE evidence.package SET notified_at = pg_catalog.now() WHERE id = target AND notified_at IS NULL;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.hold(target uuid, until timestamptz, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM evidence.note(target, reason, 'held');
    UPDATE evidence.package SET held_until = until WHERE id = target;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.dismiss(target uuid, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM evidence.note(target, reason, 'dismissed');
    DELETE FROM evidence.package WHERE id = target AND notified_at IS NULL;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION evidence.note(uuid, text, text), evidence.ask(uuid, text), evidence.read(bigint),
  evidence.mark_notified(uuid, text), evidence.hold(uuid, timestamptz, text), evidence.dismiss(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION evidence.ask(uuid, text), evidence.read(bigint), evidence.mark_notified(uuid, text),
  evidence.hold(uuid, timestamptz, text), evidence.dismiss(uuid, text) TO evidence_reader;
