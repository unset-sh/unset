// The draft store (modules/image/upload.ts `DraftStore`) on the cache Valkey, through Bun's built-in client, as web's
// rate limits are (apps/web/src/lib/server/valkey/buckets.ts). Valkey's own key expiry removes a draft after a day, so
// nothing sweeps. The cache (deploy/services/valkey) keeps nothing on disk and evicts the least recently used keys when
// full, so a restart or memory pressure can lose a draft, and the member uploads again.
// A draft is two keys with the same expiry: the WebP, and its pixel size. Keys hold the member's DID, so a draft is
// only ever found by its owner. What one account can have converted and stored is bounded by a count per member and UTC day, on the queue
// Valkey: the cache may evict a count, and a restart would forget it.
import type { ValkeyClient } from "./client.ts";
import { countOne, uncountOne } from "./counter.ts";
import { KEEP_DAY_MS, utcDay } from "./daily-counts.ts";
import type { CheckVerdicts } from "../../modules/image/served.ts";
import type { ConvertedImage } from "../../shared/records/image.ts";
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
  return {
    async start(did) {
      const day = `image-drafts-day:${did}:${utcDay(now())}`;
      const made = await countOne(queue, day, DRAFTS_A_DAY, KEEP_DAY_MS);
      if (!made.ok) return { ok: false, code: "too_many" };
      const keep = async (image: ConvertedImage, stillSignedIn: StillSignedIn) => {
        const id = crypto.randomUUID();
        // Last before the file is stored, as the conversion may have taken long.
        if (!(await stillSignedIn())) return { ok: false, code: "no_session" } as const;
        await cache.set(file(did, id), image.webp, "EX", DAY_S);
        await cache.set(pixels(did, id), `${image.width}x${image.height}`, "EX", DAY_S);
        return { ok: true, id } as const;
      };
      return { ok: true, draft: { keep, giveBack: () => uncountOne(queue, day) } };
    },
    async take(did, id) {
      const [webp, size] = await Promise.all([cache.getBuffer(file(did, id)), cache.get(pixels(did, id))]);
      const match = size === null ? null : /^([1-9][0-9]{0,4})x([1-9][0-9]{0,4})$/.exec(size);
      if (webp === null || match === null) return undefined;
      return { webp, width: Number(match[1]), height: Number(match[2]) };
    },
  };
}

/** How long a picture check's verdict is kept: a week, so a file is checked again after the check's lists change. */
// Short, so a label or takedown applied in Ozone stops a picture within minutes.
const VERDICT_S = 300;

/** Picture check verdicts by record and file hash (modules/image/served.ts `CheckVerdicts`), kept five minutes. */
export function createCheckVerdicts(client: ValkeyClient): CheckVerdicts {
  const key = (hash: string) => `picture-check:${hash}`;
  return {
    async get(hash) {
      const verdict = await client.get(key(hash));
      return verdict === "clear" || verdict === "refused" ? verdict : undefined;
    },
    async set(hash, verdict) {
      await client.set(key(hash), verdict, "EX", VERDICT_S);
    },
  };
}
