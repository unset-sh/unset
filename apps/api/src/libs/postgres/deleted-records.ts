/**
 * Whether the index can tell that a record was deleted when an older version of it is sent again. Until it can, the API
 * does not start as a reader of Tap's channel (TAP_URL in config.ts).
 */
export const KNOWS_DELETED_RECORDS = false as boolean;
