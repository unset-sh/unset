-- phase: expand
-- The chat door's lookups by unset.sh session and by member, which scanned door.browser and door.passkey.
-- query: ../chat-door/src/store.ts:findSession
-- why: speed
CREATE INDEX "browser_session_ref" ON "door"."browser" ("session_ref");
--> statement-breakpoint
-- query: ../chat-door/src/store.ts:erase
-- why: speed
CREATE INDEX "browser_localpart" ON "door"."browser" ("localpart");
--> statement-breakpoint
-- query: ../chat-door/src/store.ts:erase
-- why: speed
CREATE INDEX "passkey_localpart" ON "door"."passkey" ("localpart");
