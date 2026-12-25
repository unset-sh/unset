// Pictures on cards, read from members' own servers and from communities' tabs, through GET /users/:actor/images and the
// screening job on a real Valkey and Postgres. The servers' answers and the image worker are the test's. Fails, never
// skips, without VALKEY_URL, VALKEY_PASSWORD, PGHOST and PGUSER.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import { createPictureHashes } from "../libs/postgres/picture-hashes.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf } from "../libs/valkey/client.ts";
import { createScreenVerdicts } from "../libs/valkey/image-drafts.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";
import type { NetGuard } from "../libs/egress/index.ts";
import { didDocument, identityOver, plcAnswering } from "../libs/atproto/identity.fake.ts";
import { addPicture } from "../modules/page/pictures.ts";
import type { CardRepo } from "../shared/documents/card-repo.ts";
import { parseHeldList } from "../modules/image/safety.ts";
import { DEFAULT_STYLE } from "../shared/documents/style.ts";
import type { CommunityImagesPort } from "../modules/image/contracts.ts";
import type { Did } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { wireImages } from "./images.ts";
import { wirePagePictures } from "./page-pictures.ts";
import { until } from "./test-process.ts";
import { wireUploads } from "./uploads.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("page-pictures.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);

const VERSION = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const LISTED = "a".repeat(32) + "5".repeat(32);
const RKEYS = ["3jzfcijpj2z2a", "3jzfcijpj2z2b", "3jzfcijpj2z2c", "3jzfcijpj2z2d"];
const GROUP = "did:plc:gggggggggggggggggggggggg" as Did;
const VIEWER = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee" as Did;

/** A WebP file of its own for each record. */
const fileOf = (rkey: string) =>
  new TextEncoder().encode(`RIFF\x20\x00\x00\x00WEBPVP8L\x13\x00\x00\x00${rkey}pixels\x00`);

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());

let prefix: string;
let owner: Did;
const ends: (() => Promise<unknown>)[] = [];
const now = {
  busy: false,
  hash: "0".repeat(64),
  conversions: 0,
  together: 0,
  most: 0,
  uploads: 0,
  reported: [] as unknown[],
  tabReaders: [] as (Did | undefined)[],
  /** Members whose server takes a request and does not answer, until each of `asked` is let go. */
  silent: new Set<string>(),
  asked: [] as { readonly did: string; readonly rkey: string; readonly end: () => void }[],
};
beforeEach(async () => {
  await postgres.sql(database, "TRUNCATE app.picture_hash");
  prefix = `page-pictures-test-${crypto.randomUUID()}`;
  const letters = Array.from(
    crypto.getRandomValues(new Uint8Array(24)),
    (byte) => "abcdefghijklmnopqrstuvwxyz234567"[byte % 32],
  );
  owner = `did:plc:${letters.join("")}` as Did;
  Object.assign(now, { busy: false, hash: "0".repeat(64), conversions: 0, together: 0, most: 0, uploads: 0 });
  Object.assign(now, { reported: [], tabReaders: [], silent: new Set(), asked: [] });
});
afterEach(async () => {
  now.silent.clear();
  for (const { end } of now.asked) end();
  for (const end of ends.splice(0).toReversed()) await end();
  await wipeQueue(valkey, prefix);
});

const worker = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    if (!request.headers.has("picture-reading")) now.uploads += 1;
    if (now.busy) return Response.json({ code: "busy" }, { status: 503 });
    now.conversions += 1;
    now.together += 1;
    now.most = Math.max(now.most, now.together);
    await Bun.sleep(30);
    now.together -= 1;
    // An upload in WebP is answered with the same file, so each of them is a picture of its own.
    return new Response(await request.bytes(), {
      headers: { "image-width": "1", "image-height": "1", "picture-pdq": now.hash, "picture-pdq-quality": "90" },
    });
  },
});
afterAll(async () => {
  valkey.close();
  await worker.stop(true);
});

const FILE_CID = "bafkreih4j5i765zcp45qgcgt4eprrhjytufkk6xtshmulofcf7tju7dlum";
const BLOB = { $type: "blob", ref: { $link: FILE_CID }, mimeType: "image/webp", size: 40 } as const;
type Store = "repo" | "space";

/** The API with `rkeys` on a card in `store`: how `viewer` gets one of the pictures, and what a save reads. */
async function api({
  store = "repo",
  viewer = null,
  rkeys = RKEYS,
  limits,
  list = LISTED,
  servers = {},
}: {
  store?: Store;
  viewer?: Did | null;
  rkeys?: readonly string[];
  limits?: { account: number; all: number };
  list?: string;
  /** The host of a member's own server, by DID; one each unless given. */
  servers?: Readonly<Record<string, string>>;
} = {}) {
  const lines: string[] = [];
  const log = createLogger({ service: "api", commit: "test", env: "test", write: (line) => void lines.push(line) });
  const held = {
    list: parseHeldList(list),
    reports: async (report: unknown) => (now.reported.push(report), "filed" as const),
    hashes: createPictureHashes(pool),
    verdicts: createScreenVerdicts(valkey, `${prefix}-${Bun.hash(list)}`),
  };
  const config = {
    WEB_ORIGIN: "https://unset.example",
    PICTURE_CHECK: "skip",
    IMAGE_WORKER_URL: `http://127.0.0.1:${worker.port}`,
    IMAGE_WORKER_TIMEOUT_MS: 5_000,
  } as never;
  const identity = identityOver({
    fetch: plcAnswering((did) => didDocument(did, `https://${servers[did] ?? `${did.slice(-8)}.pds.dev`}`)),
  });
  const wired = wireImages(
    {
      config,
      log,
      guard: undefined as unknown as NetGuard,
      identity,
      pdsCall: () => Promise.reject(new Error("not used")),
      grantServer: () => Promise.reject(new Error("not used")),
      valkey: undefined,
      settledMember: async () => true,
    },
    held,
  );
  const missing = async () => ({ ok: false, reason: "not_found" }) as const;
  const read = async (did: string, rkey: string) => {
    if (now.silent.has(did)) {
      const { promise, resolve } = Promise.withResolvers<void>();
      now.asked.push({ did, rkey, end: resolve });
      await promise;
      return { ok: false, reason: "unavailable" } as const;
    }
    return { ok: true, bytes: fileOf(rkey), pixels: { width: 1, height: 1 } } as const;
  };
  const libraryImages = { ...wired.libraryImages, read: store === "repo" ? read : missing };
  const privateImages = { read: store === "space" ? read : missing };
  const communityImages: CommunityImagesPort = async (_group, rkey, _cid, reader, screen) => {
    now.tabReaders.push(reader);
    const file = await read(GROUP, rkey);
    return reader === undefined ? missing() : file.ok ? screen(file) : file;
  };
  const jobs = createJobs({ valkey: VALKEY, log, prefix });
  ends.push(() => jobs.stop());
  // Answers once the queue is connected.
  await until(async () => (await jobs.exhausted()) !== undefined);
  const { screenPicture } = wirePagePictures(
    { config, log, identity, queueValkey: valkey },
    { ...wired, libraryImages, privateImages },
    { communityImages },
    jobs,
    limits,
  );
  const page = { ok: true, profile: { did: owner, handle: "owner.test" }, visibility: "public", style: DEFAULT_STYLE };
  const shown = rkeys.map((rkey) => ({
    type: "image",
    image: { image: { uri: `at://${owner}/sh.unset.embed.image/${rkey}`, cid: VERSION }, alt: "" },
  }));
  const base = testDeps();
  const app = internalApi(
    testDeps({
      graph: {
        ...base.graph,
        safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
        side: async () => ({ ok: true, value: "none" }),
      },
      sessions: { current: async () => (viewer === null ? null : { did: viewer, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
      pictureServers: { mayAsk: async (did: Did) => (did === owner ? "yes" : "unknown") },
      libraryImages,
      privateImages,
      communityImages,
      screenPicture,
      publicProfiles: { read: async () => ({ ...page, cards: store === "repo" ? shown : [] }) as never },
      privatePages: { read: async () => ({ ok: true, cards: store === "space" ? shown : [], listed: [] }) as never },
    } as never),
  );
  const get = async (rkey: string, actor: Did = owner) => {
    const answer = await app.handle(new Request(`http://backend/users/${actor}/images/${rkey}/${VERSION}`));
    return answer.ok ? new Uint8Array(await answer.arrayBuffer()) : answer.status;
  };
  const { images } = wireUploads(
    { config, log, pool, valkey, queueValkey: valkey, identity: undefined } as never,
    wired,
    held,
  );
  const upload = async (rkey: string) => {
    const done = await images.upload(owner, fileOf(rkey), { at: new Date() }, async () => true);
    if (!done.ok) throw new Error(done.code);
    return done.draft.id;
  };
  /** Uploaded, then kept in the library by a save, whose own server takes everything. */
  const save = async (rkey: string) => {
    const repo = {
      uploadPicture: async () => ({ ok: true, file: BLOB }),
      latestCommit: async () => ({ ok: true, cid: VERSION }),
      listRecords: async () => ({ ok: true, records: [] }),
      allocateRkey: () => rkey,
      applyWrites: async () => ({ ok: true, records: [{ rkey, cid: VERSION }] }),
    } as unknown as CardRepo;
    const added = await addPicture(repo, images, owner, await upload(rkey), new Date().toISOString());
    expect(added.ok).toBe(true);
  };
  /** Asks for a picture's screen as a view without a turn does. */
  const later = (did: Did, rkey: string) =>
    screenPicture(fileOf(rkey), { store: "repo", owner: did, rkey, cid: VERSION });
  return { get, lines, upload, save, savedFrom: libraryImages.read, later };
}

const all = (app: Awaited<ReturnType<typeof api>>, rkeys: readonly string[] = RKEYS) =>
  Promise.all(rkeys.map((rkey) => app.get(rkey)));

test("a page's pictures are each screened once, one at a time, and those without a turn come at a later view", async () => {
  const app = await api();
  const first = await all(app);
  for (const [index, answer] of first.entries())
    expect([503, fileOf(RKEYS[index] ?? "")] as unknown[]).toContainEqual(answer);
  await until(async () => now.conversions === RKEYS.length);
  await until(async () => (await all(app)).every((answer) => typeof answer === "object"));
  expect(await all(app)).toEqual(RKEYS.map(fileOf));
  expect([now.conversions, now.most, now.uploads]).toEqual([RKEYS.length, 1, 0]);
}, 30_000);

test.each(["repo", "space"] as const)(
  "one on the list is shown to nobody from the %s, its owner included, and moderators are told once",
  async (store) => {
    now.hash = LISTED;
    const [rkey = ""] = RKEYS;
    for (const viewer of [VIEWER, owner]) {
      const app = await api({ store, viewer });
      expect([await app.get(rkey), await app.get(rkey)]).toEqual([404, 404]);
    }
    expect(now.reported).toEqual([
      expect.objectContaining({ subject: { kind: "account", did: owner }, automated: true }),
    ]);
    expect(now.conversions).toBe(1);
  },
);

test("while uploads keep the worker busy a picture waits, and is screened after them without another view", async () => {
  now.busy = true;
  const app = await api();
  const [rkey = ""] = RKEYS;
  expect(await app.get(rkey)).toBe(503);
  now.busy = false;
  await until(async () => now.conversions === 1);
  expect(await app.get(rkey)).toEqual(fileOf(rkey));
  expect(now.conversions).toBe(1);
}, 30_000);

test("a picture on a community's tab is screened as the reader may read it, and once for all of them", async () => {
  now.busy = true;
  const app = await api({ viewer: VIEWER });
  const [rkey = ""] = RKEYS;
  expect(await app.get(rkey, GROUP)).toBe(503);
  now.busy = false;
  await until(async () => now.conversions === 1);
  expect(await app.get(rkey, GROUP)).toEqual(fileOf(rkey));
  expect(new Set(now.tabReaders)).toEqual(new Set([VIEWER]));
  expect(now.conversions).toBe(1);
}, 30_000);

test.each([
  [{ account: 1, all: 10_000 }, "account", 1],
  [{ account: 10_000, all: 0 }, "all", 0],
] as const)(
  "the job stops at its share of the hour: %j",
  async (limits, kind, most) => {
    now.busy = true;
    const app = await api({ limits });
    expect(await all(app)).toEqual([503, 503, 503, 503]);
    now.busy = false;
    const limited = () => app.lines.filter((line) => line.includes("picture.screen_limited") && line.includes(kind));
    await until(() => limited().length >= RKEYS.length - most);
    expect(now.conversions).toBeLessThanOrEqual(most);
  },
  30_000,
);

const NO_TURN = { ok: false, reason: "unavailable" };
const didOf = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;

test.each([
  ["one member's silent server", [didOf("b"), didOf("b"), didOf("b"), didOf("b"), didOf("b")]],
  ["one silent server of several members", [didOf("b"), didOf("c"), didOf("d"), didOf("f"), didOf("h")]],
])(
  "%s does not keep the pictures of others waiting",
  async (_what, slow) => {
    now.busy = true;
    const other = didOf("j");
    const app = await api({ servers: Object.fromEntries(slow.map((did) => [did, "slow.pds.dev"])) });
    for (const did of slow) now.silent.add(did);
    for (const [n, did] of slow.entries())
      expect(await app.later(did, `3jzfcijpj2z3${"abcde"[n] ?? ""}`)).toMatchObject(NO_TURN);
    await until(() => now.asked.length > 0);
    expect(await app.later(other, "3jzfcijpj2z4a")).toMatchObject(NO_TURN);
    now.busy = false;
    // Nobody asks again: the job does it.
    await until(async () => now.conversions === 1);
    // One of theirs is asked for at a time, and none of them was shown.
    expect(now.asked.length).toBe(1);
  },
  30_000,
);

/** As after a restart of the cache, or 30 days: every verdict it held is gone. */
const emptyCache = async () => {
  await valkey.send("EVAL", [
    'for _, key in ipairs(redis.call("KEYS", ARGV[1])) do redis.call("DEL", key) end',
    "0",
    `picture-screen:*:${prefix}*`,
  ]);
};
const FIFTY = Array.from({ length: 50 }, (_, index) => `3jzfcijpj2z${String(index + 10)}`);

test("50 pictures saved here are all shown at the first view after the cache was emptied", async () => {
  const app = await api({ rkeys: FIFTY });
  for (const rkey of FIFTY) await app.save(rkey);
  now.conversions = 0;
  await emptyCache();
  expect(await all(app, FIFTY)).toEqual(FIFTY.map(fileOf));
  expect(now.conversions).toBe(0);
}, 60_000);

test("a picture that was only uploaded leaves no row of its hashes, and one that was saved leaves one", async () => {
  const app = await api();
  const rows = () => postgres.sql(database, "SELECT count(*) FROM app.picture_hash");
  const [draft = "", saved = ""] = RKEYS;
  await app.upload(draft);
  expect(await rows()).toBe("0");
  await app.save(saved);
  expect(await rows()).toBe("1");
});

test("a stored row that is no answer of the worker does not clear a picture on the list", async () => {
  now.hash = LISTED;
  const [rkey = ""] = RKEYS;
  const file = new Bun.CryptoHasher("sha256").update(fileOf(rkey)).digest("hex");
  await postgres.sql(
    database,
    `INSERT INTO app.picture_hash (file, pdqs) VALUES ('\\x${file}', '[{"hash": "", "quality": 90}]')`,
  );
  expect(await (await api()).get(rkey)).toBe(404);
  expect(now.conversions).toBe(1);
});

test("a picture from another server that was screened once needs no worker after the cache was emptied", async () => {
  const [rkey = ""] = RKEYS;
  const app = await api();
  expect(await app.get(rkey)).toEqual(fileOf(rkey));
  await emptyCache();
  now.busy = true;
  expect(await (await api()).get(rkey)).toEqual(fileOf(rkey));
});

test("a new list is asked of every picture screened before, which show without a gap unless it has them", async () => {
  now.hash = "f".repeat(64);
  const app = await api({ rkeys: RKEYS });
  for (const rkey of RKEYS) await app.save(rkey);
  now.busy = true;
  const other = await api({ list: `${LISTED}\n${"0".repeat(64)}` });
  expect(await all(other)).toEqual(RKEYS.map(fileOf));
  const matching = await api({ list: "f".repeat(64) });
  expect(await all(matching)).toEqual([404, 404, 404, 404]);
  expect(now.reported.length).toBeGreaterThan(0);
});

test("a save reads the picture whether or not it was screened, so a card can always be closed", async () => {
  now.busy = true;
  const [rkey = ""] = RKEYS;
  expect((await (await api()).savedFrom(owner, rkey)).ok).toBe(true);
});
