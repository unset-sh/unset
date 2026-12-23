-- phase: expand
-- The PDQ hashes of picture files the known-abuse screen cleared, by the file's SHA-256 (apps/api picture-hashes.ts), so
-- that no file is hashed twice and a new list is asked of them. No account is stored. A daily job deletes the rows whose
-- picture nobody has looked at for a year. The table can be emptied at any time: pictures are then hashed again.
CREATE TABLE "app"."picture_hash" (
	"file" bytea PRIMARY KEY,
	"pdqs" jsonb NOT NULL,
	"seen_on" date DEFAULT CURRENT_DATE NOT NULL,
	CONSTRAINT "picture_hash_file" CHECK (length("file") = 32),
	CONSTRAINT "picture_hash_pdqs" CHECK (jsonb_typeof("pdqs") = 'array')
);
--> statement-breakpoint
-- query: src/libs/postgres/picture-hashes.ts:sweep
-- why: speed
CREATE INDEX "picture_hash_seen" ON "app"."picture_hash" ("seen_on");
--> statement-breakpoint
-- backend alone uses it. A file's hashes never change, so only the day it was last looked at can.
GRANT SELECT, INSERT (file, pdqs), UPDATE (seen_on), DELETE ON app.picture_hash TO backend;
