-- phase: contract
-- Core operations are named by their lexicon NSIDs from Core 2.0.0 (packages/plugin-contract). Code from before reads
-- the new names as unknown and drops them, so a rollback leaves installations granting nothing until re-granted.
UPDATE "app"."plugin_installation"
SET "operations" = (
  SELECT COALESCE(jsonb_agg(CASE WHEN op = 'profile.read@1' THEN 'sh.unset.plugin.profile.read' ELSE op END), '[]'::jsonb)
  FROM jsonb_array_elements_text("operations") AS op
);
