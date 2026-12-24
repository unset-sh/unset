// How often a space host's word brings a visit at once. The word itself is always taken: @atproto/pds 0.6.0 sends an
// update once and never again (dist/api/com/atproto/space/util.js, deliverSpaceUpdate), so a refused one is a change that
// nobody hears of until the daily sweep. One over the limit has the visit made later, with all that come until then.
// Counted in this process, only for spaces whose token was right, so no stranger can use any of it up.

/** For one space: 5 at once, then one a minute. */
const SPACE = { capacity: 5, perMs: 1 / 60_000 };
/** For all of them together: 300 at once, then 10 a second. */
const SERVER = { capacity: 300, perMs: 10 / 1_000 };
/** When the visit is made that was not made at once. */
export const LATER_MS = 60_000;

type Bucket = { left: number; at: number };
type Size = { readonly capacity: number; readonly perMs: number };

const refill = (bucket: Bucket, { capacity, perMs }: Size, now: number) => {
  bucket.left = Math.min(capacity, bucket.left + (now - bucket.at) * perMs);
  bucket.at = now;
  return bucket;
};

/** Whether `space` may have its visit at once; counts it if so. */
export function createNoticeLimit(now: () => number = () => performance.now()) {
  const server: Bucket = { left: SERVER.capacity, at: now() };
  const spaces = new Map<string, Bucket>();
  let sweptAt = now();
  /** A space that has all of its own again needs no entry. */
  const sweep = (at: number) => {
    if (at - sweptAt < LATER_MS) return;
    sweptAt = at;
    for (const [space, bucket] of spaces) if (refill(bucket, SPACE, at).left >= SPACE.capacity) spaces.delete(space);
  };
  return (space: string): boolean => {
    const at = now();
    sweep(at);
    const own = refill(spaces.get(space) ?? { left: SPACE.capacity, at }, SPACE, at);
    if (own.left < 1 || refill(server, SERVER, at).left < 1) return false;
    own.left -= 1;
    server.left -= 1;
    spaces.set(space, own);
    return true;
  };
}
