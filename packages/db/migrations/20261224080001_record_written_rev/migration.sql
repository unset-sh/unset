-- phase: expand
ALTER TABLE "appview"."record" ADD COLUMN "written_rev" text;--> statement-breakpoint
-- What the index has was taken as written at its revision until now, and stays so.
UPDATE appview.record SET written_rev = rev WHERE NOT unconfirmed;
