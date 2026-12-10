-- phase: expand
-- Evidence packages for a known-abuse picture match (domains/image/evidence.ts), in schema evidence, apart from member
-- data and outside account deletion. `backend` may insert a package and run the retention sweep, nothing more: no
-- function or grant lets it read a package back, and each package is sealed to a key it does not hold.
-- `evidence_reader` is a group with no login: Alex grants it to the person who answers a police request. It opens,
-- marks and holds packages only through the functions below, each of which writes the access log first.
-- Retention (Alex, 2026-12-09): 21 days from the day the police were notified, longer only while a court order holds a
-- package (`held_until`); a package never notified is destroyed when a moderator dismisses it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'evidence_reader') THEN
    CREATE ROLE evidence_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
CREATE SCHEMA evidence;
--> statement-breakpoint
GRANT USAGE ON SCHEMA evidence TO backend, evidence_reader;
--> statement-breakpoint
CREATE TABLE "evidence"."access" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "evidence"."access_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"package_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"who" text NOT NULL,
	"reason" text NOT NULL,
	"action" text NOT NULL,
	CONSTRAINT "access_action" CHECK ("action" IN ('open', 'notified', 'held', 'dismissed', 'destroyed')),
	CONSTRAINT "access_who" CHECK (length("who") BETWEEN 1 AND 200),
	CONSTRAINT "access_reason" CHECK (length("reason") BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE TABLE "evidence"."package" (
	"id" uuid PRIMARY KEY,
	"sealed" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notified_at" timestamp with time zone,
	"held_until" timestamp with time zone,
	CONSTRAINT "package_sealed" CHECK ("sealed" ~ '^b1\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "package_manifest" CHECK (jsonb_typeof("manifest") = 'object')
);

--> statement-breakpoint
GRANT INSERT (id, sealed, manifest) ON evidence.package TO backend;
--> statement-breakpoint
CREATE FUNCTION evidence.log(package uuid, who text, reason text, action text) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
    INSERT INTO evidence.access (package_id, who, reason, action) VALUES (package, who, reason, action);
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.expire() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    gone uuid;
    count integer := 0;
  BEGIN
    FOR gone IN
      DELETE FROM evidence.package
      WHERE notified_at <= pg_catalog.now() - interval '21 days'
        AND (held_until IS NULL OR held_until <= pg_catalog.now())
      RETURNING id
    LOOP
      PERFORM evidence.log(gone, 'retention', 'past 21 days from the police notification', 'destroyed');
      count := count + 1;
    END LOOP;
    RETURN count;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.open(target uuid, who text, reason text) RETURNS TABLE (sealed text, manifest jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM evidence.log(target, who, reason, 'open');
    RETURN QUERY SELECT p.sealed, p.manifest FROM evidence.package p
      WHERE p.id = target
        AND NOT coalesce(p.notified_at <= pg_catalog.now() - interval '21 days'
                         AND (p.held_until IS NULL OR p.held_until <= pg_catalog.now()), false);
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.mark_notified(target uuid, who text, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM evidence.log(target, who, reason, 'notified');
    UPDATE evidence.package SET notified_at = pg_catalog.now() WHERE id = target AND notified_at IS NULL;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.hold(target uuid, until timestamptz, who text, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM evidence.log(target, who, reason, 'held');
    UPDATE evidence.package SET held_until = until WHERE id = target;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION evidence.dismiss(target uuid, who text, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM evidence.log(target, who, reason, 'dismissed');
    DELETE FROM evidence.package WHERE id = target AND notified_at IS NULL;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION evidence.log(uuid, text, text, text), evidence.expire(), evidence.open(uuid, text, text),
  evidence.mark_notified(uuid, text, text), evidence.hold(uuid, timestamptz, text, text),
  evidence.dismiss(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION evidence.expire() TO backend;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION evidence.open(uuid, text, text), evidence.mark_notified(uuid, text, text),
  evidence.hold(uuid, timestamptz, text, text), evidence.dismiss(uuid, text, text) TO evidence_reader;
