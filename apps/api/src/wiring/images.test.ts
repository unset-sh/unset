import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { CheckVerdicts } from "../modules/image/served.ts";
import { parseHeldList } from "../modules/image/safety.ts";
import type { Did } from "../shared/identity/index.ts";
import { DEFAULT_STYLE } from "../shared/documents/style.ts";
import { didDocument, identityOver, plcAnswering } from "../libs/atproto/identity.fake.ts";
import type { NetGuard } from "../libs/egress/index.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { wireImages } from "./images.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const FOLLOWER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const OZONE = "did:plc:cccccccccccccccccccccccc";
const RKEY = "3jzfcijpj2z2i";
const VERSION = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const FILE = new Uint8Array([82, 73, 70, 70]);

/** The status `viewer` gets for a picture in the owner's space, on a card both are shown, under Ozone's `labels`. */
async function picture(viewer: Did, labels: readonly string[] | "down"): Promise<number> {
  const guard = {
    request: async () => {
      if (labels === "down") throw new Error("no answer");
      const body = { labels: labels.map((val) => ({ src: OZONE, uri: OWNER, val, cts: "2026-12-01T12:00:00.000Z" })) };
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(JSON.stringify(body)),
      };
    },
  } as unknown as NetGuard;
  const { privateImages } = wireImages(
    {
      config: { WEB_ORIGIN: "https://unset.example", OZONE_URL: "http://ozone:3000", OZONE_DID: OZONE } as never,
      log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
      guard,
      identity: identityOver({ fetch: plcAnswering(() => undefined) }),
      pdsCall: (async () => ({ kind: "ok", value: { bytes: FILE, pixels: { width: 1, height: 1 } } })) as never,
      grantServer: async () => undefined,
      valkey: undefined,
      settledMember: async () => true,
    },
    { list: undefined, reports: undefined, verdicts: undefined, hashes: undefined },
  );
  const image = { image: { uri: `at://${OWNER}/sh.unset.embed.image/${RKEY}`, cid: VERSION }, alt: "" };
  const base = testDeps();
  const app = internalApi(
    testDeps({
      graph: {
        ...base.graph,
        safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
        side: async () => ({ ok: true, value: "none" }),
      },
      sessions: { current: async () => ({ did: viewer, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
      libraryImages: { read: async () => ({ ok: false, reason: "not_found" }) },
      privateImages,
      publicProfiles: {
        read: async () => ({
          ok: true,
          profile: { did: OWNER, handle: "owner.test" },
          cards: [],
          visibility: "public",
          style: DEFAULT_STYLE,
        }),
      },
      privatePages: { read: async () => ({ ok: true, cards: [{ type: "image", image } as never], listed: [] }) },
    }),
  );
  return (await app.handle(new Request(`http://backend/users/${OWNER}/images/${RKEY}/${VERSION}`))).status;
}

test("a private card's picture is served to others only once the picture check clears it", async () => {
  expect(await picture(FOLLOWER, [])).toBe(200);
  expect(await picture(FOLLOWER, ["!takedown"])).toBe(404);
  expect(await picture(FOLLOWER, "down")).toBe(503);
});

test("the owner sees their own private picture whatever the check says", async () => {
  expect(await picture(OWNER, ["!takedown"])).toBe(200);
  expect(await picture(OWNER, "down")).toBe(200);
});

/**
 * The API's reads of private pictures, whose servers answer only once told to. `serverOf`: where each owner's grant is
 * for, which is where they are read. Their DID documents each name another server, as while an account moves.
 */
function heldReads(serverOf: (did: string) => string | undefined) {
  const under = new Map<string, number>();
  const waiting: { readonly did: string; readonly answer: () => void }[] = [];
  const most = { all: 0, member: 0, server: 0 };
  const count = (key: string, by: number) => {
    under.set(key, (under.get(key) ?? 0) + by);
    return under.get(key) ?? 0;
  };
  const pdsCall = async (_context: unknown, did: string) => {
    const keys = { all: "all", member: did, server: `at ${serverOf(did)}` };
    for (const each of ["all", "member", "server"] as const) most[each] = Math.max(most[each], count(keys[each], 1));
    await new Promise<void>((answer) => waiting.push({ did, answer }));
    for (const key of Object.values(keys)) count(key, -1);
    return { kind: "ok", value: { bytes: FILE, pixels: { width: 1, height: 1 } } };
  };
  const documents = plcAnswering((did) => didDocument(did, `https://${did.slice(8, 12)}.example.com`));
  const { privateImages } = wireImages(
    {
      config: { WEB_ORIGIN: "http://127.0.0.1:8080" } as never,
      log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
      guard: {} as NetGuard,
      identity: identityOver({ fetch: documents }),
      pdsCall: pdsCall as never,
      grantServer: async (did) => serverOf(did),
      valkey: undefined,
      settledMember: async () => true,
    },
    { list: undefined, reports: undefined, verdicts: undefined, hashes: undefined },
  );
  return { read: privateImages.read, waiting, most };
}
const owner = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;

test.each([
  ["servers that are known", (did: string) => `https://pds${did.charCodeAt(8) % 4}.example.com`],
  // Those of the first two are not, and count as one.
  [
    "servers of which one is not",
    (did: string) => ((did[8] ?? "") < "e" ? undefined : `https://${did[8]}.example.com`),
  ],
])(
  "a process reads 48 private pictures at once, 16 of one server's and 6 of one member's, from %s",
  async (_what, at) => {
    const { read, waiting, most } = heldReads(at);
    // The owner's own reads and a viewer's share the places.
    const reads = [..."abcdefghijkl"].flatMap((letter) =>
      Array.from({ length: 8 }, (_, each) =>
        read(owner(letter), RKEY, VERSION, each % 2 === 0 ? owner(letter) : FOLLOWER),
      ),
    );
    let ended = false;
    const all = Promise.all(reads).finally(() => (ended = true));
    await Bun.sleep(50);
    expect(waiting).toHaveLength(48);
    while (!ended) {
      waiting.shift()?.answer();
      await Bun.sleep(1);
    }
    expect((await all).every((each) => each.ok)).toBe(true);
    expect(most).toEqual({ all: 48, member: 6, server: 16 });
  },
);

test("two servers that do not answer leave a third one's pictures their places", async () => {
  const { read, waiting } = heldReads((did) => {
    const letter = did[8] ?? "";
    return `https://${letter < "i" ? "slow1" : letter < "q" ? "slow2" : "quick"}.example.com`;
  });
  for (const letter of "abcdefghijklmnop")
    for (let at = 0; at < 6; at += 1) void read(owner(letter), RKEY, VERSION, FOLLOWER);
  await Bun.sleep(50);
  expect(waiting).toHaveLength(32);
  const theirs = read(owner("z"), RKEY, VERSION, owner("z"));
  await Bun.sleep(50);
  const asked = waiting.find(({ did }) => did === owner("z"));
  expect(asked).toBeDefined();
  asked?.answer();
  expect(await theirs).toMatchObject({ ok: true });
});

test("a member who moves to another server while their picture waits is counted at the new one", async () => {
  const at = new Map([..."abcdef"].map((letter) => [owner(letter) as string, letter < "d" ? "old" : "new"]));
  const { read, waiting, most } = heldReads((did) => `https://${at.get(did) ?? "old"}.example.com`);
  const answer = async (whose: string) => {
    waiting
      .splice(
        waiting.findIndex(({ did }) => at.get(did) === whose),
        1,
      )[0]
      ?.answer();
    await Bun.sleep(20);
  };
  const begun = () => waiting.some(({ did }) => did === owner("z"));
  // Both servers have the 16 reads they may have.
  for (const [did] of at)
    for (let each = 0; each < (did === owner("a") || did === owner("d") ? 4 : 6); each += 1)
      void read(did as Did, RKEY, VERSION, FOLLOWER);
  await Bun.sleep(20);
  expect(waiting).toHaveLength(32);
  const moved = read(owner("z"), RKEY, VERSION, owner("z"));
  await Bun.sleep(20);
  at.set(owner("z"), "new");
  await answer("old");
  expect(begun()).toBe(false);
  await answer("new");
  expect(begun()).toBe(true);
  // The place it had at the old one is free again.
  void read(owner("y"), RKEY, VERSION, FOLLOWER);
  await Bun.sleep(20);
  expect(waiting.some(({ did }) => did === owner("y"))).toBe(true);
  expect(most.server).toBe(16);
  waiting.find(({ did }) => did === owner("z"))?.answer();
  expect(await moved).toMatchObject({ ok: true });
});

const LISTED = "a".repeat(32) + "5".repeat(32);
/** The CID of a file as its bytes give it: CIDv1, raw, SHA-256, in base32 (https://atproto.com/specs/data-model). */
function cidOf(bytes: Uint8Array): string {
  const all = [1, 0x55, 0x12, 32, ...createHash("sha256").update(bytes).digest()];
  const bits = all.map((byte) => byte.toString(2).padStart(8, "0")).join("");
  const letters = bits.match(/.{1,5}/g) ?? [];
  return `b${letters.map((five) => "abcdefghijklmnopqrstuvwxyz234567"[Number.parseInt(five.padEnd(5, "0"), 2)]).join("")}`;
}

describe("an avatar from the member's own server", () => {
  const PNG = new TextEncoder().encode("\x89PNG\r\n\x1a\nfake");
  const chunk = (name: string) => `${name}\x06\x00\x00\x00pixels`;
  const WEBP = new TextEncoder().encode(`RIFF\x12\x00\x00\x00WEBP${chunk("VP8L")}`);
  const MADE = new TextEncoder().encode("RIFF\x04\x00\x00\x00WEBP");
  /** What the network and the worker answer now, and what they were asked. */
  const start = () => ({
    file: PNG,
    labels: [] as string[],
    hash: "0".repeat(64),
    conversions: 0,
    uploads: 0,
    busy: false,
    reported: [] as unknown[],
    filed: "filed" as "filed" | "unavailable",
  });
  const now: Omit<ReturnType<typeof start>, "file"> & { file: Uint8Array | undefined } = start();
  beforeEach(() => void Object.assign(now, start()));
  const worker = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      now.conversions += 1;
      if (!request.headers.has("picture-reading")) now.uploads += 1;
      await Bun.sleep(20);
      if (now.busy) return Response.json({ code: "busy" }, { status: 503 });
      const headers = {
        "image-width": "1",
        "image-height": "1",
        // A picture with transparency: only its last hash, on grey, is the one asked for.
        "picture-pdq": [...Array.from({ length: 3 }, () => "0".repeat(64)), now.hash].join(" "),
        "picture-pdq-quality": "0 0 0 90",
      };
      return new Response(MADE, { headers });
    },
  });
  afterAll(() => worker.stop(true));

  const network = {
    request: async (_policy: unknown, { url }: { url: string }) => {
      const { host, pathname } = new URL(url);
      const json = (body: unknown) => ({
        status: 200,
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(JSON.stringify(body)),
      });
      if (host === "ozone:3000") {
        const cts = "2026-12-01T12:00:00.000Z";
        return json({ labels: now.labels.map((val) => ({ src: OZONE, uri: OWNER, val, cts })) });
      }
      const { file } = now;
      if (pathname.endsWith("getBlob")) return { status: 200, headers: { "content-type": "image/png" }, body: file };
      const avatar = file && {
        $type: "blob",
        ref: { $link: cidOf(file) },
        mimeType: file === PNG ? "image/png" : "image/webp",
        size: file.length,
      };
      const value = { $type: "sh.unset.actor.profile", ...(avatar ? { avatar } : {}) };
      return json({ uri: `at://${OWNER}/sh.unset.actor.profile/self`, cid: VERSION, value });
    },
  } as unknown as NetGuard;
  /** Verdicts kept as the cache keeps them, for APIs that share it. */
  function cache(): CheckVerdicts {
    const kept = new Map<string, "clear" | "refused">();
    return { get: async (key) => kept.get(key), set: async (key, verdict) => void kept.set(key, verdict) };
  }
  /** GET /users/<owner>/avatar as a visitor: its status, and the file when there is one. */
  function reader({ list = LISTED, verdicts }: { list?: string | null; verdicts?: CheckVerdicts } = {}) {
    const { libraryImages } = wireImages(
      {
        config: {
          WEB_ORIGIN: "https://unset.example",
          OZONE_URL: "http://ozone:3000",
          OZONE_DID: OZONE,
          IMAGE_WORKER_URL: `http://127.0.0.1:${worker.port}`,
          IMAGE_WORKER_TIMEOUT_MS: 5_000,
        } as never,
        log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
        guard: network,
        identity: identityOver({ fetch: plcAnswering(() => didDocument(OWNER, "https://pds.test")) }),
        pdsCall: () => Promise.reject(new Error("not used")),
        grantServer: () => Promise.reject(new Error("not used")),
        valkey: undefined,
        settledMember: async () => true,
      },
      {
        list: list === null ? undefined : parseHeldList(list),
        reports: async (report) => (now.reported.push(report), now.filed),
        verdicts,
        hashes: undefined,
      },
    );
    const none = { of: async () => [] };
    const app = internalApi(
      testDeps({ libraryImages, narrowings: none as never, sessions: { current: async () => null } }),
    );
    return async () => {
      const answer = await app.handle(new Request(`http://backend/users/${OWNER}/avatar`));
      return answer.ok ? new Uint8Array(await answer.arrayBuffer()) : answer.status;
    };
  }

  test("in another format is converted once for reads at the same time and after", async () => {
    const read = reader();
    const together = await Promise.all([read(), read(), read()]);
    for (const answer of [...together, await read()]) expect(answer).toEqual(MADE);
    expect([now.conversions, now.uploads]).toEqual([1, 0]);
  });

  test("is gone as soon as its owner removes it or moderators label it", async () => {
    const read = reader();
    expect(await read()).toEqual(MADE);
    now.labels = ["!takedown"];
    expect(await read()).toBe(404);
    now.labels = [];
    now.file = undefined;
    expect(await read()).toBe(404);
  });

  test("is tried again after the worker was busy", async () => {
    for (const file of [PNG, WEBP]) {
      const read = reader();
      Object.assign(now, { file, busy: true });
      expect(await read()).toBe(503);
      now.busy = false;
      expect(typeof (await read())).toBe("object");
    }
  });

  test("that is WebP is shown as it is, once the worker's hashes of it match nothing", async () => {
    now.file = WEBP;
    const verdicts = cache();
    expect(await reader({ verdicts })()).toEqual(WEBP);
    expect(await reader({ verdicts })()).toEqual(WEBP);
    expect([now.conversions, now.uploads]).toEqual([1, 0]);
  });

  test("on the known-abuse list is not shown in any format, and the moderators are told once", async () => {
    for (const file of [PNG, WEBP]) {
      Object.assign(now, start(), { file, hash: LISTED });
      const verdicts = cache();
      const read = reader({ verdicts });
      expect(await Promise.all([read(), read()])).toEqual([404, 404]);
      expect(await reader({ verdicts })()).toBe(404);
      expect(now.reported).toEqual([
        expect.objectContaining({ subject: { kind: "account", did: OWNER }, automated: true }),
      ]);
    }
  });

  test("on the list stays unseen when the moderators cannot be told, who are told at the next read", async () => {
    Object.assign(now, { hash: LISTED, filed: "unavailable" });
    const read = reader({ verdicts: cache() });
    expect(await read()).toBe(404);
    now.filed = "filed";
    expect([await read(), await read()]).toEqual([404, 404]);
    expect(now.reported).toHaveLength(2);
  });

  test("is shown nowhere without a list, and without the worker's work under an empty one", async () => {
    now.file = WEBP;
    expect(await reader({ list: null })()).toBe(503);
    expect(await reader({ list: "" })()).toEqual(WEBP);
    expect(now.conversions).toBe(0);
  });
});
