-- phase: expand
-- A court order's date holds a package against dismissal too, as it does against the retention sweep. The line of the
-- refused dismissal stays, and the answer is false.
CREATE OR REPLACE FUNCTION evidence.dismiss(target uuid, reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    PERFORM evidence.note(target, reason, 'dismissed');
    DELETE FROM evidence.package
     WHERE id = target AND notified_at IS NULL
       AND (held_until IS NULL OR held_until <= pg_catalog.clock_timestamp());
    RETURN FOUND;
  END
  $$;
