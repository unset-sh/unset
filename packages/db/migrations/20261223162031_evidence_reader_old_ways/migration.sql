-- phase: contract
-- The functions that took the reader's name from the caller, and gave a package in the transaction that logged it, are
-- closed to `evidence_reader`. `evidence.ask`, `evidence.read` and the others of 20261223161943 take their place. No
-- process calls either; a person does, by hand.
REVOKE EXECUTE ON FUNCTION evidence.open(uuid, text, text), evidence.mark_notified(uuid, text, text),
  evidence.hold(uuid, timestamptz, text, text), evidence.dismiss(uuid, text, text) FROM evidence_reader;
