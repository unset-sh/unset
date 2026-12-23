-- phase: expand
-- Room for four copies of the API as `backend`: in a rollout two that are stopping can still be there beside two new
-- ones, and together they can open 108 (scripts/staging-connection-budget.test.ts adds them up).
ALTER ROLE backend CONNECTION LIMIT 112;
