-- phase: expand
-- The latest change of a plugin is the one with the highest number, so a number that skips ahead would leave none for
-- the change after it. Each takes the number after the last; of two made at once the primary key refuses the second.
CREATE FUNCTION app.plugin_switch_number() RETURNS trigger
  LANGUAGE plpgsql SET search_path = '' AS $$
  BEGIN
    IF NEW.change IS DISTINCT FROM (
      SELECT coalesce(max(s.change), 0)::bigint + 1 FROM app.plugin_switch s
       WHERE s.author = NEW.author AND s.plugin = NEW.plugin
    ) THEN
      RAISE EXCEPTION 'a change takes the number after the last one' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.plugin_switch_number() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER plugin_switch_number BEFORE INSERT ON app.plugin_switch
  FOR EACH ROW EXECUTE FUNCTION app.plugin_switch_number();
