-- phase: contract
-- Two rights that no process uses any more. The record that a member deleted their account goes only in app.come_back,
-- which runs as the owner once they agree to the terms again (20261223031849), so `backend` needs no DELETE there: with
-- it, a fault in the API could show a deleted member again. And the index's row about an account goes only when
-- `backend` erases its member; the reader, `indexer`, writes it and marks it inactive.
REVOKE DELETE ON app.erased_member FROM backend;
--> statement-breakpoint
REVOKE DELETE ON appview.account FROM indexer;
