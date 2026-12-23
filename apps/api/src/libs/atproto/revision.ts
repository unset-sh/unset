import { TID } from "@atproto/common-web";

/**
 * When the commit of revision `rev` was made, in seconds since 1970, by the clock of the PDS that made it. A revision is
 * a TID, which holds microseconds (atproto.com/specs/tid).
 */
export const revisionTime = (rev: string): number => TID.fromStr(rev).timestamp() / 1_000_000;
