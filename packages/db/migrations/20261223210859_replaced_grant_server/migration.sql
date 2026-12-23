-- phase: expand
-- The server that gave a grant that waits for its end, so the hourly cleanup shares its tries out among servers
-- (libs/postgres/replaced-grants.ts). Those waiting now have none and count for their account alone.
ALTER TABLE "app"."replaced_grant" ADD COLUMN "server" text;
