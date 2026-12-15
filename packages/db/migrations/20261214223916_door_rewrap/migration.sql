-- phase: expand
-- The door's `seal:rewrap` (apps/chat-door/src/rewrap.ts) moves a lock key and a passkey salt onto its active seal key:
-- the same secret, re-wrapped, written back only where the row still holds the value it read.
GRANT UPDATE (lock_key) ON door.browser TO door;
--> statement-breakpoint
GRANT UPDATE (salt) ON door.prf_salt TO door;
