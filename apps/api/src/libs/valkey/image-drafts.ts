// The draft store (modules/image/upload.ts `DraftStore`) on the cache Valkey, through Bun's built-in client, as web's
// rate limits are (apps/web/src/lib/server/valkey/buckets.ts). Valkey's own key expiry removes a draft after a day, so
// nothing sweeps. The cache (deploy/services/valkey) keeps nothing on disk and evicts the least recently used keys when
// full, so a restart or memory pressure can lose a draft, and the member uploads again.
// A draft is three keys with the same expiry: the WebP, its pixel size, and its hashes, which go to Postgres only once a
// save puts the picture in a record. Keys hold the member's DID, so a draft is
// only ever found by its owner. What one account can have converted and stored is bounded by a count per member and UTC day, on the queue
// Valkey: the cache may evict a count, and a restart would forget it.
import type { ValkeyClient } from "./client.ts";
import { countOne, uncountOne } from "./counter.ts";
import { KEEP_DAY_MS, utcDay } from "./daily-counts.ts";
import type { CheckVerdicts } from "../../modules/image/served.ts";
import type { ConvertedImage } from "../../shared/records/image.ts";
import { type FileHashes, pictureHashes, type ScreenCounts } from "../../modules/image/contracts.ts";
import type { DraftStore, StillSignedIn } from "../../modules/image/upload.ts";

/** How long a draft lasts. */
const DAY_S = 24 * 60 * 60;
/** Pictures one member may send a day, refused ones too: 50 at 1.5 MB is at most 75 MB of memory per member. */
const DRAFTS_A_DAY = 50;

export function createDraftStore(
  valkeys: { readonly cache: ValkeyClient; readonly queue: ValkeyClient },
  now: () => Date = () => new Date(),
): DraftStore {
  const { cache, queue } = valkeys;
  const file = (did: string, id: string) => `image-draft:${did}:${id}`;
  const pixels = (did: string, id: string) => `image-draft-size:${did}:${id}`;
  const hashed = (did: string, id: string) => `image-draft-hashes:${did}:${id}`;
  return {
    async start(did) {
      const day = `image-drafts-day:${did}:${utcDay(now())}`;
      const made = await countOne(queue, day, DRAFTS_A_DAY, KEEP_DAY_MS);
      if (!made.ok) return { ok: false, code: "too_many" };
      const keep = async (image: ConvertedImage, hashes: FileHashes, stillSignedIn: StillSignedIn) => {
        const id = crypto.randomUUID();
        // Last before the file is stored, as the conversion may have taken long.
        if (!(await stillSignedIn())) return { ok: false, code: "no_session" } as const;
        await cache.set(file(did, id), image.webp, "EX", DAY_S);
        await cache.set(pixels(did, id), `${image.width}x${image.height}`, "EX", DAY_S);
        await cache.set(hashed(did, id), JSON.stringify(hashes), "EX", DAY_S);
        return { ok: true, id } as const;
      };
      return { ok: true, draft: { keep, giveBack: () => uncountOne(queue, day) } };
    },
    async take(did, id) {
      const [webp, size, hashes] = await Promise.all([
        cache.getBuffer(file(did, id)),
        cache.get(pixels(did, id)),
        cache.get(hashed(did, id)),
      ]);
      const match = size === null ? null : /^([1-9][0-9]{0,4})x([1-9][0-9]{0,4})$/.exec(size);
      if (webp === null || match === null) return undefined;
      return { webp, width: Number(match[1]), height: Number(match[2]), hashes: hashesOf(hashes) };
    },
  };
}

/** A draft's hashes as `keep` wrote them, or undefined when they are gone or no answer of the worker. */
function hashesOf(value: string | null): FileHashes | undefined {
  if (value === null) return undefined;
  const { file, pdqs } = JSON.parse(value) as FileHashes;
  const read = pictureHashes(pdqs);
  return read === undefined ? undefined : { file, pdqs: read };
}

/** How long a picture check's verdict is kept: a week, so a file is checked again after the check's lists change. */
// Short, so a label or takedown applied in Ozone stops a picture within minutes.
const VERDICT_S = 300;

/** How long the known-abuse screen's verdict on a picture is kept. A new list asks again at once. */
const SCREENED_S = 30 * DAY_S;

/** Raise it when pictures are hashed, or hashes read or matched, in another way: older verdicts then stop counting. */
const SCREEN_VERSION = 2;

/**
 * The known-abuse screen's verdicts on pictures from other servers (modules/image/found-pictures.ts), each good for the
 * `list` it was given by and for `SCREEN_VERSION`.
 */
export function createScreenVerdicts(client: ValkeyClient, list: string): CheckVerdicts {
  return verdictsOf(client, (hash) => `picture-screen:${SCREEN_VERSION}:${list}:${hash}`, SCREENED_S);
}

const HOUR_MS = 60 * 60 * 1000;

/** Pictures the screening job may take in an hour: for one account, and in all. */
export type ScreenLimits = { readonly account: number; readonly all: number };
const SCREENS_AN_HOUR: ScreenLimits = { account: 300, all: 3_000 };

/** The screening job's counts (modules/image/page-pictures.ts), on the queue Valkey, which evicts nothing. */
export function createScreenCounts(
  queue: ValkeyClient,
  { account, all }: ScreenLimits = SCREENS_AN_HOUR,
): ScreenCounts {
  const countOf = (whose: string) => `picture-screens:${whose}`;
  return {
    async start(did) {
      const [own, every] = [countOf(did), countOf("all")] as const;
      if (!(await countOne(queue, own, account, HOUR_MS)).ok) return "account";
      if ((await countOne(queue, every, all, HOUR_MS)).ok) {
        return { giveBack: async () => void (await Promise.all([uncountOne(queue, own), uncountOne(queue, every)])) };
      }
      await uncountOne(queue, own);
      return "all";
    },
  };
}

/** Picture check verdicts by record and file hash (modules/image/served.ts `CheckVerdicts`), kept five minutes. */
export function createCheckVerdicts(client: ValkeyClient): CheckVerdicts {
  return verdictsOf(client, (hash) => `picture-check:${hash}`, VERDICT_S);
}

function verdictsOf(client: ValkeyClient, key: (hash: string) => string, seconds: number): CheckVerdicts {
  return {
    async get(hash) {
      const verdict = await client.get(key(hash));
      return verdict === "clear" || verdict === "refused" ? verdict : undefined;
    },
    async set(hash, verdict) {
      await client.set(key(hash), verdict, "EX", seconds);
    },
  };
}
