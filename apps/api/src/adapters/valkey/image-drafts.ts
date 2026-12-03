// The draft store (domains/image/upload.ts `DraftStore`) on Valkey, through Bun's built-in client (Bun 1.4.5
// `RedisClient`, bun-types redis.d.ts; Valkey speaks the same protocol), as web's rate limits are
// (apps/web/src/lib/server/valkey/buckets.ts). Valkey's own key expiry removes a draft after a day, so nothing sweeps,
// and Valkey keeps nothing on disk (deploy/services/valkey): a restart loses drafts, and the member uploads again.
// A draft is two keys with the same expiry: the WebP, and its pixel size. Keys hold the member's DID, so a draft is
// only ever found by its owner. A daily counter per member bounds what one account can store.
import { RedisClient } from "bun";
import type { CheckVerdicts } from "../../domains/image/served.ts";
import type { ConvertedImage, DraftStore } from "../../domains/image/upload.ts";

/** How long a draft lasts, and the window the daily count covers. */
const DAY_S = 24 * 60 * 60;
/** Drafts one member may make a day: 50 at 1.5 MB is at most 75 MB of memory per member. */
const DRAFTS_A_DAY = 50;

export type ValkeyOptions = {
  readonly url: string;
  readonly password?: string;
  /** The CA that signed Valkey's certificate, for `rediss:`. */
  readonly ca?: string;
  readonly timeoutMs: number;
};

function clientOf(options: ValkeyOptions): RedisClient {
  const url = new URL(options.url);
  if (options.password !== undefined) url.password = encodeURIComponent(options.password);
  return new RedisClient(url.href, {
    // Commands wait for the connection (Bun's offline queue) up to the connection timeout; an upload is slow anyway,
    // and a store that stays down fails the upload as `unavailable`.
    connectionTimeout: options.timeoutMs,
    ...(url.protocol === "rediss:" ? { tls: options.ca === undefined ? true : { ca: options.ca } } : {}),
  });
}

export function createDraftStore(options: ValkeyOptions): DraftStore {
  const client = clientOf(options);
  const file = (did: string, id: string) => `image-draft:${did}:${id}`;
  const pixels = (did: string, id: string) => `image-draft-size:${did}:${id}`;
  return {
    async put(did, image: ConvertedImage) {
      const count = `image-drafts-today:${did}`;
      const made = await client.incr(count);
      // Every time, not only on the first: a counter whose first EXPIRE was lost would otherwise never reset.
      await client.send("EXPIRE", [count, String(DAY_S), "NX"]);
      if (made > DRAFTS_A_DAY) return { ok: false };
      const id = crypto.randomUUID();
      await client.set(file(did, id), image.webp, "EX", DAY_S);
      await client.set(pixels(did, id), `${image.width}x${image.height}`, "EX", DAY_S);
      return { ok: true, id };
    },
    async take(did, id) {
      const [webp, size] = await Promise.all([client.getBuffer(file(did, id)), client.get(pixels(did, id))]);
      const match = size === null ? null : /^([1-9][0-9]{0,4})x([1-9][0-9]{0,4})$/.exec(size);
      if (webp === null || match === null) return undefined;
      return { webp, width: Number(match[1]), height: Number(match[2]) };
    },
  };
}

/** How long a picture check's verdict is kept: a week, so a file is checked again after the check's lists change. */
// Short, so a label or takedown applied in Ozone stops a picture within minutes.
const VERDICT_S = 300;

/** Picture check verdicts by record and file hash (domains/image/served.ts `CheckVerdicts`), kept five minutes. */
export function createCheckVerdicts(options: ValkeyOptions): CheckVerdicts {
  const client = clientOf(options);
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
