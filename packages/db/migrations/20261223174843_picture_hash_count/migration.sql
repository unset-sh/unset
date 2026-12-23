-- phase: contract
-- A picture has one to three hashes. A row with none would match no list, so it would clear a picture nobody hashed.
-- Rows can go at any time: their pictures are then hashed again.
DELETE FROM app.picture_hash
 WHERE NOT CASE WHEN jsonb_typeof(pdqs) = 'array' THEN jsonb_array_length(pdqs) BETWEEN 1 AND 3 ELSE false END;
--> statement-breakpoint
-- lock: the CHECK reads app.picture_hash once, a row of about 300 bytes for each picture.
ALTER TABLE "app"."picture_hash" DROP CONSTRAINT "picture_hash_pdqs", ADD CONSTRAINT "picture_hash_pdqs" CHECK (CASE WHEN jsonb_typeof("pdqs") = 'array' THEN jsonb_array_length("pdqs") BETWEEN 1 AND 3 ELSE false END);
