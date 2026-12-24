// The record key a new card or bookmark is made with. Both are keyed by TIDs, which the writer of a record may choose
// (atproto.com/specs/record-key), so the editor or the bookmark button names it once and every save, also one sent
// again, means the same record.

/** The alphabet of a TID, in sort order (atproto.com/specs/tid). */
const ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";

/** `value` in `length` characters of the alphabet, five bits each. */
function encoded(value: number, length: number): string {
  let text = "";
  for (let rest = value; text.length < length; rest = Math.floor(rest / 32)) text = `${ALPHABET[rest % 32]}${text}`;
  return text;
}

/** Tells this window's (or web server's) keys from another's made in the same microsecond: the ten random bits of a TID. */
const clock = Math.floor(Math.random() * 1024);
/** The microseconds of the last key: two made in the same millisecond still differ. */
let last = 0;

/** A new TID, later than every one before it made here. */
export function newRecordKey(): string {
  last = Math.max(Date.now() * 1000, last + 1);
  return encoded(last, 11) + encoded(clock, 2);
}
