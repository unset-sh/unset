// Why a call to a member's own repo or space did not work, in the words every feature answers with.

/** Why the member's repo could not be read or written. */
export type StoreFailure =
  /** The PDS could not be reached in time, or answered a server error. */
  | "pds_unreachable"
  /** The member's grant is gone (revoked or refresh failed). Their browsers stay signed in, and they reconnect. */
  | "session_ended"
  /** The grant does not cover the record's collection. */
  | "scope_missing"
  /** The PDS refused the call for another reason. */
  | "failed";
