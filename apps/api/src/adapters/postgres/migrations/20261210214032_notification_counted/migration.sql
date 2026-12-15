-- phase: expand
-- A notification from a sender the member keeps off the badge is listed but not counted
-- (domains/notifications/settings.ts). Existing rows count, as before.
ALTER TABLE "app"."notification" ADD COLUMN "counted" boolean DEFAULT true NOT NULL;--> statement-breakpoint
GRANT SELECT (counted), INSERT (counted) ON app.notification TO backend;
