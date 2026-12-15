import { describe, expect, test } from "bun:test";
import type { ImageConverter } from "../image/upload.ts";
import { PICTURE_PROXY_PATH, pictureLink, readPictureLink } from "./link.ts";
import { createPictureProxy, type PictureCache, type SourceRead } from "./proxy.ts";

const KEY = new Uint8Array(32).fill(7);
const OTHER = new Uint8Array(32).fill(8);
const NOW = 1_800_000_000;
const SOURCE = "https://images.example/cat.jpg";
const webp = new Uint8Array([1, 2, 3]);

const linkTo = (link: Parameters<typeof pictureLink>[1]) => {
  const path = pictureLink(KEY, link);
  if (path === null) throw new Error("no link");
  return path;
};

describe("picture links", () => {
  test("a_link_reads_back_only_with_our_key_and_before_it_expires", () => {
    const once = linkTo({ source: SOURCE, size: "thumb", kept: false, expires: NOW + 60 });
    expect(once.startsWith(PICTURE_PROXY_PATH)).toBe(true);
    expect(readPictureLink(KEY, once, NOW)).toEqual({ source: SOURCE, size: "thumb", kept: false, expires: NOW + 60 });
    expect(readPictureLink(OTHER, once, NOW)).toBeNull();
    expect(readPictureLink(KEY, once, NOW + 60)).toBeNull();
    const kept = linkTo({ source: SOURCE, size: "full", kept: true });
    expect(readPictureLink(KEY, kept, NOW + 10 ** 9)).toEqual({ source: SOURCE, size: "full", kept: true });
  });

  test("a_changed_payload_or_signature_is_no_link", () => {
    const path = linkTo({ source: SOURCE, size: "thumb", kept: true });
    const [payload = "", signature = ""] = path.slice(PICTURE_PROXY_PATH.length).split("/");
    const forged = Buffer.from(JSON.stringify({ u: "https://elsewhere.example/", s: "thumb", k: 1 })).toString(
      "base64url",
    );
    expect(readPictureLink(KEY, `${PICTURE_PROXY_PATH}${forged}/${signature}`, NOW)).toBeNull();
    expect(readPictureLink(KEY, `${PICTURE_PROXY_PATH}${payload}/${"A".repeat(43)}`, NOW)).toBeNull();
    expect(readPictureLink(KEY, `${path}/extra`, NOW)).toBeNull();
    expect(readPictureLink(KEY, `/elsewhere/${payload}/${signature}`, NOW)).toBeNull();
  });

  test("only_a_plain_https_source_gets_a_link", () => {
    for (const source of [
      "http://images.example/a.jpg",
      "https://images.example:8443/a.jpg",
      "https://user:pass@images.example/a.jpg",
      "javascript:alert(1)",
      `https://images.example/${"a".repeat(2048)}`,
    ]) {
      expect(pictureLink(KEY, { source, size: "thumb", kept: true })).toBeNull();
    }
  });
});

describe("picture proxy", () => {
  function proxyWith(options: { read?: SourceRead; convert?: ImageConverter; cache?: PictureCache } = {}) {
    const reads: string[] = [];
    const sides: (number | undefined)[] = [];
    const proxy = createPictureProxy({
      key: KEY,
      read:
        options.read ??
        ((url) => {
          reads.push(url);
          return Promise.resolve({ ok: true, bytes: new Uint8Array([9]) });
        }),
      convert:
        options.convert ??
        ((_bytes, side) => {
          sides.push(side);
          return Promise.resolve({
            ok: true,
            image: { webp, width: 1, height: 1 },
            pdq: { hash: "0".repeat(64), quality: 0 },
          });
        }),
      ...(options.cache ? { cache: options.cache } : {}),
      nowS: () => NOW,
      maxInFlight: 1,
    });
    return { proxy, reads, sides };
  }

  function memoryCache() {
    const stored = new Map<string, Uint8Array>();
    const cache: PictureCache = {
      get: (key) => Promise.resolve(stored.get(key) ?? null),
      put: (key, value) => {
        stored.set(key, value);
        return Promise.resolve();
      },
    };
    return { cache, stored };
  }

  test("a_one_off_picture_is_fetched_converted_at_its_size_and_never_stored", async () => {
    const { cache, stored } = memoryCache();
    const { proxy, reads, sides } = proxyWith({ cache });
    const answer = await proxy(linkTo({ source: SOURCE, size: "thumb", kept: false, expires: NOW + 60 }));
    expect(answer).toEqual({ ok: true, webp, kept: false });
    expect(reads).toEqual([SOURCE]);
    expect(sides).toEqual([512]);
    expect(stored.size).toBe(0);
  });

  test("a_kept_picture_is_stored_once_and_served_from_the_cache_after", async () => {
    const { cache, stored } = memoryCache();
    const { proxy, reads, sides } = proxyWith({ cache });
    const path = linkTo({ source: SOURCE, size: "full", kept: true });
    expect(await proxy(path)).toEqual({ ok: true, webp, kept: true });
    expect(await proxy(path)).toEqual({ ok: true, webp, kept: true });
    expect(reads).toHaveLength(1);
    expect(sides).toEqual([2560]);
    expect(stored.size).toBe(1);
  });

  test("a_cache_that_fails_does_not_stop_the_picture", async () => {
    const broken: PictureCache = {
      get: () => Promise.reject(new Error("down")),
      put: () => Promise.reject(new Error("down")),
    };
    const { proxy } = proxyWith({ cache: broken });
    expect(await proxy(linkTo({ source: SOURCE, size: "thumb", kept: true }))).toEqual({ ok: true, webp, kept: true });
  });

  test("no_link_of_ours_fetches_nothing", async () => {
    const { proxy, reads } = proxyWith();
    expect(await proxy(`${PICTURE_PROXY_PATH}abc/${"A".repeat(43)}`)).toEqual({ ok: false, code: "not_found" });
    expect(reads).toHaveLength(0);
  });

  test("a_source_or_picture_refusal_is_refused_and_the_worker_state_passes_through", async () => {
    const path = linkTo({ source: SOURCE, size: "thumb", kept: true });
    const refusing = proxyWith({ read: () => Promise.resolve({ ok: false, code: "refused" }) });
    expect(await refusing.proxy(path)).toEqual({ ok: false, code: "refused" });
    const animated = proxyWith({ convert: () => Promise.resolve({ ok: false, code: "animated" }) });
    expect(await animated.proxy(path)).toEqual({ ok: false, code: "refused" });
    const busy = proxyWith({ convert: () => Promise.resolve({ ok: false, code: "busy" }) });
    expect(await busy.proxy(path)).toEqual({ ok: false, code: "busy" });
  });

  test("past_the_fetches_at_once_answers_busy", async () => {
    let release = () => {};
    const held = new Promise<{ ok: true; bytes: Uint8Array }>((resolve) => {
      release = () => resolve({ ok: true, bytes: new Uint8Array([9]) });
    });
    const { proxy } = proxyWith({ read: () => held });
    const path = linkTo({ source: SOURCE, size: "thumb", kept: true });
    const first = proxy(path);
    expect(await proxy(path)).toEqual({ ok: false, code: "busy" });
    release();
    expect((await first).ok).toBe(true);
  });
});
