-- phase: expand
-- Room for an API that reads the public records itself, as `indexer`: each of the four copies there can be in a rollout
-- opens three, and the separate indexer three more while one takes over from the other
-- (scripts/staging-connection-budget.test.ts adds them up).
ALTER ROLE indexer CONNECTION LIMIT 16;
