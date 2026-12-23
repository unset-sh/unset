-- phase: expand
-- No event is raised by the clock any more (packages/plugin-contract), so the grants for the hourly and the daily one go
-- from the installations that hold them. `updated_at` stays: what a member allowed has not changed. The previous release
-- reads the rows as before and finds nobody to run those two events for.
UPDATE "app"."plugin_installation"
SET "operations" = "operations" - ARRAY['sh.unset.plugin.event.hourly', 'sh.unset.plugin.event.daily']
WHERE "operations" ?| ARRAY['sh.unset.plugin.event.hourly', 'sh.unset.plugin.event.daily'];
