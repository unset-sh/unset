-- phase: expand
-- More connections for `backend`, the role of the API and the graph worker. Together with a second API during a rolling
-- restart they can open 81 (scripts/staging-connection-budget.test.ts adds them up); at 40 the last ones were refused.
ALTER ROLE backend CONNECTION LIMIT 84;
