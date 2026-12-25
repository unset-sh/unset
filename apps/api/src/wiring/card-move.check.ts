// A card's move between the public repo and the personal space, on a real PDS: the process dies at each batch it sends,
// or another app changes the card before each request, and the page job goes on from what is left. Whatever happens, the
// newest words are kept, a card on its way to fewer people ends in the space alone, and a member who is asked can end it.
// Runs as libs/atproto/space-fence.check.ts does (`bun run check:fence`), and fails, not skips, without the PDS and Postgres.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bytesMatchCid } from "@unset-sh/lexicons";
import { type CardMoves, pictureFiles, setCardVisibility } from "../modules/page/card-visibility.ts";
import { finishPage } from "../modules/page/finish-narrowings.ts";
import { moveLoosePictures } from "../modules/page/loose-pictures.ts";
import type { CardRepo } from "../shared/documents/card-repo.ts";
import type { Narrowings } from "../shared/documents/narrowing.ts";
import { IMAGE_COLLECTION } from "../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { noted } from "../shared/documents/repo-head.ts";
import { PROFILE_COLLECTION } from "../shared/records/profile.ts";
import { createStyles, STYLE_COLLECTION, STYLE_KEY } from "../shared/documents/style.ts";
import { createVersionedRecord } from "../shared/documents/record-store.ts";
import { PAGE_COLLECTION, type Visibility } from "../shared/documents/visibility.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { agentOf, callsThrough, identity, newAccount, PDS } from "../libs/atproto/accounts.check.ts";
import { createRecordStore } from "../libs/atproto/pds/record-store.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { memberClient } from "../libs/atproto/pds/repo-client.ts";
import { findSpace, putRecord, readFile, readRecord } from "../libs/atproto/pds/space-client.ts";
import { createPrivateImages, createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { createPublicImages } from "../libs/atproto/public-image.ts";

const KEY = "3jzfcijpj2z2a";
const PICTURE = "3jzfcijpj2z2p";
const NOW = "2026-12-22T12:00:00.000Z";
/** A record type of another app. */
const ALBUM_COLLECTION = "com.example.album";
const FIRST = "first words";
const NEWER = "newer words";
/** One black pixel. */
const WEBP = new Uint8Array(Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"));

let postgres: TestPostgres;
let recorded: Narrowings;
beforeAll(async () => {
  postgres = await startTestPostgres();
  recorded = createPageNarrowings(await postgres.connectAs(await postgres.migratedDatabase(), "backend"));
}, 60_000);
afterAll(() => postgres?.stop());

type Place = "public" | "private";
type Card = { readonly content: { readonly images: readonly { readonly image: object; readonly alt: string }[] } };
const isBatch = (method: string) => method.endsWith(".applyWrites");
class Died extends Error {}

/** What meets the next requests: called with each one's method before it is sent; `after` once it was answered. */
type Meets = { before?(method: string): Promise<void>; after?(method: string): Promise<void> };

/** `WEBP` with an XMP chunk, as another app may have written it. */
const WITH_XMP = (() => {
  const chunk = (type: string, data: Uint8Array) => {
    const head = Buffer.alloc(8);
    head.write(type, "latin1");
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
  };
  const flags = Buffer.alloc(10);
  flags[0] = 0x04;
  const body = [chunk("VP8X", flags), Buffer.from(WEBP).subarray(12), chunk("XMP ", Buffer.from("<x>made here</x>"))];
  const all = Buffer.concat([Buffer.from(WEBP).subarray(0, 12), ...body]);
  all.writeUInt32LE(all.length - 8, 4);
  return new Uint8Array(all);
})();

/** A member with one card, a picture whose alternative text is its words, in the store `start`. `readers`: the real ones. */
async function member(start: Place, bytes: Uint8Array = WEBP, readers = false) {
  const { did } = await newAccount();
  const direct = agentOf(did);
  const client = memberClient(direct, did);
  let meets: Meets = {};
  let dead = false;
  const alive = () => {
    if (dead) throw new Died();
  };
  const fetchHandler = async (path: `/${string}`, init: RequestInit) => {
    alive();
    const method = path.slice("/xrpc/".length).split("?")[0] ?? "";
    await meets.before?.(method);
    alive();
    const answer = await direct.fetchHandler(path, init);
    await meets.after?.(method);
    alive();
    return answer;
  };
  const pdsCall = callsThrough(did, fetchHandler);
  /** The process that died writes nothing to Postgres either. */
  const narrowings: Narrowings = {
    ...recorded,
    of: async (...args) => (alive(), recorded.of(...args)),
    begin: async (...args) => (alive(), recorded.begin(...args)),
    update: async (...args) => (alive(), recorded.update(...args)),
    clear: async (...args) => (alive(), recorded.clear(...args)),
    sending: async (...args) => (alive(), recorded.sending(...args)),
    sentOn: async (...args) => (alive(), recorded.sentOn(...args)),
  };
  // As wiring/page-cards.ts makes it.
  const stores = { public: noted(createCardRepo(pdsCall), narrowings), private: createSpaceCardRepo(pdsCall) };
  const noAvatar = () => Promise.reject(new Error("no avatar here"));
  const files = readers
    ? pictureFiles({
        public: createPublicImages({ fetch, fileFetch: fetch, identity, avatar: noAvatar }).readStored,
        private: createPrivateImages(pdsCall).read,
      })
    : { read: () => Promise.resolve(bytes) };
  const moves: CardMoves = {
    stores,
    files,
    narrowings,
    withdraw: () => Promise.resolve(true),
    expect: () => Promise.resolve(true),
    held: () => true,
    now: () => NOW,
  };

  const uploaded = await stores[start].uploadPicture(did, bytes);
  if (!uploaded.ok) throw new Error("picture not uploaded");
  const picture = {
    $type: IMAGE_COLLECTION,
    image: uploaded.file,
    aspectRatio: { width: 1, height: 1 },
    createdAt: NOW,
  };
  const image = { uri: `at://${did}/${IMAGE_COLLECTION}/${PICTURE}`, cid: await stores[start].recordCid(picture) };
  const card = {
    $type: CARD_COLLECTION,
    content: { $type: "sh.unset.card.pictures", images: [{ image, alt: FIRST }] },
  };
  const uri = `at://${did}/${CARD_COLLECTION}/${KEY}`;
  const page = (more: object) => ({ $type: PAGE_COLLECTION, createdAt: NOW, ...more });
  const write = async (store: CardRepo, writes: Parameters<CardRepo["applyWrites"]>[1]) => {
    const head = await store.latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const written = await store.applyWrites(did, writes, head.cid);
    if (!written.ok) throw new Error(written.failure);
  };
  await write(stores[start], [
    { op: "create", collection: IMAGE_COLLECTION, rkey: PICTURE, record: picture },
    { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card },
    {
      op: "create",
      collection: PAGE_COLLECTION,
      rkey: "self",
      record: page({ cards: [start === "public" ? { uri } : { uri, visibility: "only-me" }] }),
    },
  ]);
  if (start === "private")
    await write(stores.public, [
      { op: "create", collection: PAGE_COLLECTION, rkey: "self", record: page({ visibility: "public", cards: [] }) },
    ]);

  const copyIn = async (place: Place) => {
    const read = await stores[place].loadCard(did, KEY);
    if (!read.ok && read.failure !== "not_found") throw new Error("not read back");
    return read.ok ? { cid: read.cid, card: read.value as Card } : undefined;
  };
  return {
    did,
    move: (level: Visibility | null, keep?: string) =>
      setCardVisibility(moves, did, KEY, keep ?? null, level, keep === undefined ? "member" : "choice"),
    /** The CID the public record of the picture names for its file, and the file in the space as it is kept there. */
    files: async () => {
      const listed = await stores.public.listRecords(did, IMAGE_COLLECTION);
      if (!listed.ok) throw new Error(listed.failure);
      const space = await findSpace(client, did);
      const named = uploaded.file.ref.$link;
      const kept = space === undefined ? null : await readFile(client, space, named);
      return { inRepo: listed.records.length, named, kept };
    },
    /** The page job's try, until it has nothing left to do. */
    work: async () => {
      const pages = {
        get: () => Promise.resolve({ ok: true, stored: "public" } as const),
        resume: () => Promise.resolve(true),
        reconcile: () => Promise.resolve("now" as const),
      };
      let owes = true;
      const rest = {
        publish: async () => {
          owes = (await moveLoosePictures({ stores, files, narrowings }, did)).ended !== "done";
          return true;
        },
        owed: () => Promise.resolve(owes),
        active: () => Promise.resolve(true),
      };
      return finishPage({ moves, pages, ...rest, dropAvatar: noAvatar }, did);
    },
    meet: (next: Meets) => {
      meets = next;
    },
    die: () => {
      dead = true;
    },
    /** The next process, with nothing in its way. */
    restart: () => {
      meets = {};
      dead = false;
    },
    /** The member's look as the settings page reads and saves it, and the record of the page that carries it. */
    styles: createStyles(
      stores.public,
      createVersionedRecord(createRecordStore(pdsCall, { collection: STYLE_COLLECTION, rkey: STYLE_KEY })),
    ),
    page: async () => {
      const read = await stores.public.loadPage(did);
      if (!read.ok) throw new Error("not read back");
      return read.value as Record<string, unknown>;
    },
    /** Puts `look` in the record a look had of its own before; with none given, what is there. */
    earlierLook: async (look?: object) => {
      const at = { repo: did, collection: STYLE_COLLECTION, rkey: STYLE_KEY };
      if (look !== undefined) {
        const record = { $type: STYLE_COLLECTION, createdAt: NOW, ...look };
        await direct.com.atproto.repo.putRecord({ ...at, record, validate: false });
      }
      const { data } = await direct.com.atproto.repo.listRecords({ repo: did, collection: STYLE_COLLECTION });
      return data.records[0]?.value;
    },
    /** Another app writes a record that has nothing to do with the page. */
    writeAside: () =>
      direct.com.atproto.repo.createRecord({
        repo: did,
        collection: "com.example.note",
        record: { $type: "com.example.note", text: "aside" },
        validate: false,
      }),
    /** Another app keeps the picture in a record of its own: by its `file`, or by the `address` of Unset's record. */
    pinElsewhere: async (by: "file" | "address") => {
      const picture = by === "file" ? { file: uploaded.file } : { subject: image };
      const record = { $type: ALBUM_COLLECTION, picture };
      await direct.com.atproto.repo.createRecord({ repo: did, collection: ALBUM_COLLECTION, record, validate: false });
    },
    albums: async () => {
      const { data } = await direct.com.atproto.repo.listRecords({ repo: did, collection: ALBUM_COLLECTION });
      return data.records.map(({ uri, cid, value }) => ({ uri, cid, value }));
    },
    /** What the PDS answers anyone, signed in to nothing, who asks for the picture's file: null when it has none. */
    fileForAnyone: async () => {
      const query = new URLSearchParams({ did, cid: uploaded.file.ref.$link });
      const answer = await fetch(`${PDS}/xrpc/com.atproto.sync.getBlob?${query.toString()}`);
      if (answer.ok) return new Uint8Array(await answer.arrayBuffer());
      const { error } = (await answer.json()) as { error?: string };
      if (error !== "BlobNotFound") throw new Error(`getBlob answered ${answer.status} ${error}`);
      return null;
    },
    /** Another app puts other words in the copy in `place`, by the PDS's own call; false when there is none. */
    changeElsewhere: async (place: Place): Promise<boolean> => {
      const space = place === "private" ? await findSpace(client, did) : undefined;
      if (place === "private" && space === undefined) return false;
      const at = { collection: CARD_COLLECTION, rkey: KEY };
      const inRepo = { repo: did, ...at };
      let stored: Card;
      try {
        const found =
          space === undefined
            ? (await direct.com.atproto.repo.getRecord(inRepo)).data
            : await readRecord(client, space, at);
        stored = found.value as Card;
      } catch {
        return false;
      }
      const images = stored.content.images.map((each) => ({ ...each, alt: NEWER }));
      const record = { ...stored, content: { ...stored.content, images } };
      if (space === undefined) await direct.com.atproto.repo.putRecord({ ...inRepo, record });
      else await putRecord(client, space, at, record);
      return true;
    },
    /** Another app deletes the repo's page, and the member has the profile `record`, if any. */
    losePage: async (record?: { $type: string; displayName: string }) => {
      if (record !== undefined)
        await direct.com.atproto.repo.putRecord({
          repo: did,
          collection: PROFILE_COLLECTION,
          rkey: "self",
          record,
          validate: false,
        });
      await direct.com.atproto.repo.deleteRecord({ repo: did, collection: PAGE_COLLECTION, rkey: "self" });
    },
    repoRecords: async (collection: string) => {
      const read = await stores.public.listRecords(did, collection);
      if (!read.ok) throw new Error("not read back");
      return read.records;
    },
    head: async () => {
      const read = await stores.public.latestCommit(did);
      if (!read.ok) throw new Error("not read back");
      return read.cid;
    },
    /** The card, sent to the repo by a change that read it at `head`. */
    publishLate: (head: string) =>
      stores.public.applyWrites(did, [{ op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card }], head),
    copyIn,
    /** The words of each copy there is, how often each page names the card, and the pictures left in the repo. */
    now: async () => {
      const look = async (place: Place) => {
        const [copy, listing] = [await copyIn(place), await stores[place].loadPage(did)];
        if (!listing.ok) throw new Error("not read back");
        const { cards = [] } = (listing.value ?? {}) as { cards?: { uri: string }[] };
        return [copy?.card.content.images[0]?.alt, cards.filter((entry) => entry.uri === uri).length] as const;
      };
      const images = await stores.public.listRecords(did, IMAGE_COLLECTION);
      if (!images.ok) throw new Error("not read back");
      const [open, closed] = [await look("public"), await look("private")];
      return {
        public: open[0],
        private: closed[0],
        listed: [open[1], closed[1]],
        publicPictures: images.records.length,
      };
    },
    state: async () => (await recorded.of(did)).find((row) => row.card === KEY)?.state,
  };
}
type Member = Awaited<ReturnType<typeof member>>;

const MOVES = [
  { name: "to fewer people", start: "public", level: "only-me", other: "private" },
  { name: "to everyone", start: "private", level: null, other: "public" },
] as const;
type Move = (typeof MOVES)[number];

const moved = ({ level }: Move, words: string) =>
  level === null
    ? { public: words, private: undefined, listed: [1, 0], publicPictures: 1 }
    : { public: undefined, private: words, listed: [0, 1], publicPictures: 0 };

/** The move's requests, so each test can stand at every one of them. */
async function requestsOf(move: Move): Promise<readonly string[]> {
  const m = await member(move.start);
  const sent: string[] = [];
  m.meet({ before: (method) => Promise.resolve(void sent.push(method)) });
  expect(await m.move(move.level)).toMatchObject({ ok: true });
  m.restart();
  // The page job takes the picture out of the repo afterwards.
  expect(await m.now()).toEqual({ ...moved(move, FIRST), publicPictures: 1 });
  expect(await m.work()).toBe("done");
  expect(await m.now()).toEqual(moved(move, FIRST));
  return sent;
}

/** Has the process die at batch `at` of the move, before it is sent or once it has landed. */
async function dieAt(m: Member, move: Move, at: number, when: "before" | "after") {
  let batches = 0;
  m.meet({
    [when]: (method: string) => {
      if (isBatch(method) && (batches += 1) === at) m.die();
      return Promise.resolve();
    },
  });
  await m.move(move.level).catch((error: unknown) => {
    if (!(error instanceof Died)) throw error;
  });
  m.restart();
}

/** Has the page job try, then the member end what it leaves to them, keeping `words`. */
async function end(m: Member, move: Move, words: string) {
  expect(await m.work()).toBe("done");
  const left = await m.now();
  expect([left.public, left.private]).toContain(words);
  // A change to more people is never finished without the member.
  if (move.level !== null && (await m.state()) !== "conflict") return expect(left).toEqual(moved(move, words));
  const place = left.public === words ? "public" : "private";
  const cid = (await m.copyIn(place))?.cid ?? undefined;
  expect(await m.move(move.level, cid)).toMatchObject({ ok: true });
  expect(await m.work()).toBe("done");
  expect(await m.now()).toEqual(moved(move, words));
}

describe.each(MOVES)("a card on its way $name", (move) => {
  test.each(["before", "after"] as const)(
    "whose process dies %s each batch ends in one place, with its words",
    async (when) => {
      const batches = (await requestsOf(move)).filter(isBatch).length;
      expect(batches).toBeGreaterThan(1);
      for (let at = 1; at <= batches; at += 1) {
        const m = await member(move.start);
        await dieAt(m, move, at, when);
        await end(m, move, FIRST);
      }
    },
    120_000,
  );

  test.each((["before", "after"] as const).flatMap((when) => [move.start, move.other].map((copy) => ({ when, copy }))))(
    "whose process dies $when a batch, and whose $copy copy another app then changes, keeps the new words",
    async ({ when, copy }) => {
      const batches = (await requestsOf(move)).filter(isBatch).length;
      let changed = 0;
      for (let at = 1; at <= batches; at += 1) {
        const m = await member(move.start);
        await dieAt(m, move, at, when);
        if (!(await m.changeElsewhere(copy))) continue;
        changed += 1;
        await end(m, move, NEWER);
      }
      expect(changed).toBeGreaterThan(0);
    },
    120_000,
  );

  test("that another app changes before any request of the move keeps the new words", async () => {
    const requests = await requestsOf(move);
    for (const [at, method] of requests.entries()) {
      // A batch to a space names no version, so a change in the one trip between the last look and the batch is not
      // seen (space-repo.ts `latestCommit`). com.atproto.space.applyWrites has no swap to close that with.
      if (method === "com.atproto.space.applyWrites" && move.start === "private") continue;
      const m = await member(move.start);
      let sent = 0;
      let changed = false;
      m.meet({
        before: async () => {
          if (sent++ === at) changed = await m.changeElsewhere(move.start);
        },
      });
      await m.move(move.level);
      m.restart();
      if (changed) await end(m, move, NEWER);
    }
  }, 300_000);
});

describe("the picture of a card that left the repo", () => {
  test.each([
    ["as Unset writes one", WEBP],
    ["with metadata of another app", WITH_XMP],
  ])(
    "%s is the same file in the space once the repo has none",
    async (_name, bytes) => {
      const m = await member("public", bytes, true);
      expect(await m.move("only-me")).toMatchObject({ ok: true });
      expect(await m.files()).toMatchObject({ inRepo: 1 });
      expect(await m.work()).toBe("done");
      const { inRepo, named, kept } = await m.files();
      expect(inRepo).toBe(0);
      if (kept === null) throw new Error("no file in the space");
      expect(await bytesMatchCid(named, kept)).toBe(true);
      expect(Buffer.from(kept).equals(bytes)).toBe(true);
    },
    60_000,
  );
});

describe("a record of another app that uses the picture of a card that left the repo", () => {
  test.each([
    ["names its file, which anyone can still read", "file", true],
    ["names the address of Unset's record, and the file goes with that", "address", false],
  ] as const)(
    "is left as it is when it %s",
    async (_name, by, readable) => {
      const m = await member("public", WITH_XMP, true);
      await m.pinElsewhere(by);
      const before = await m.albums();
      expect(before).toHaveLength(1);
      expect(await m.fileForAnyone()).toEqual(WITH_XMP);
      expect(await m.move("only-me")).toMatchObject({ ok: true });
      expect(await m.work()).toBe("done");
      expect(await m.files()).toMatchObject({ inRepo: 0 });
      expect(await m.albums()).toEqual(before);
      expect(await m.fileForAnyone()).toEqual(readable ? WITH_XMP : null);
    },
    60_000,
  );
});

describe("a look saved on a page", () => {
  test("goes from its earlier record into the page, and stays there while the page's card moves away and back", async () => {
    const m = await member("public");
    const before = await m.page();
    await m.earlierLook({ accent: "rose", typography: "mono" });
    const read = await m.styles.get(m.did);
    if (!read.ok) throw new Error(read.reason);
    expect(read.style).toMatchObject({ accent: "rose", typography: "mono" });
    const saved = await m.styles.edit(m.did, { accent: "blue" }, read.style.cid);
    if (!saved.ok) throw new Error(saved.reason);
    expect(await m.page()).toEqual({ ...before, style: { accent: "blue", typography: "mono" } });
    expect(await m.earlierLook()).toBeUndefined();
    // The version computed here is the one the look has once the PDS gives it back.
    expect(await m.styles.get(m.did)).toEqual(saved);
    for (const level of ["only-me", null] as const) {
      expect(await m.move(level)).toMatchObject({ ok: true });
      expect(await m.page()).toMatchObject({ style: { accent: "blue" } });
      expect(await m.styles.get(m.did)).toEqual(saved);
    }
    expect(await m.now()).toMatchObject({ public: FIRST, private: undefined });
    expect(await m.styles.edit(m.did, { accent: "rose" }, read.style.cid)).toEqual({ ok: false, reason: "conflict" });
  });

  test("is not refused for a record another app writes meanwhile, and puts back nothing that app changed", async () => {
    const m = await member("public");
    let aside = 0;
    m.meet({
      before: async (method) => {
        if (isBatch(method) && (aside += 1) === 1) await m.writeAside();
      },
    });
    expect(await m.styles.edit(m.did, { typography: "mono" }, "")).toMatchObject({ ok: true });
    m.restart();
    expect(aside).toBe(2);
    expect(await m.page()).toMatchObject({ style: { typography: "mono" } });
    expect(await m.now()).toMatchObject({ public: FIRST, listed: [1, 0] });
  });

  test("is refused while there is no page: none is made, and a look in the earlier record stays and still counts", async () => {
    const m = await member("public");
    await m.losePage();
    const earlier = await m.earlierLook({ accent: "rose" });
    const head = await m.head();
    const read = await m.styles.get(m.did);
    if (!read.ok) throw new Error(read.reason);
    expect(read.style).toMatchObject({ accent: "rose" });
    expect(await m.styles.edit(m.did, { accent: "blue" }, read.style.cid)).toEqual({ ok: false, reason: "no_page" });
    expect(await m.head()).toBe(head);
    expect(await m.repoRecords(PAGE_COLLECTION)).toEqual([]);
    expect(await m.earlierLook()).toEqual(earlier);
  });
});

describe("an opening that got no answer, and may still land", () => {
  /** A private card whose opening did not reach the repo yet, and the head it was built on. */
  const opening = async () => {
    const m = await member("private");
    const head = await m.head();
    m.meet({
      before: (method) =>
        method === "com.atproto.repo.applyWrites" ? Promise.reject(new Error("no answer")) : Promise.resolve(),
    });
    expect(await m.move(null).catch(() => ({ ok: false }))).toMatchObject({ ok: false });
    m.restart();
    // It would land still.
    expect(await m.head()).toBe(head);
    return { m, head };
  };

  test.each(["friends", "only-me"] as const)("is refused once the member chose %s", async (level) => {
    const { m, head } = await opening();
    expect(await m.move(level)).toMatchObject({ ok: true });
    expect(await m.head()).not.toBe(head);
    expect(await m.publishLate(head)).toEqual({ ok: false, failure: "conflict" });
    expect(await m.work()).toBe("done");
    expect(await m.now()).toMatchObject({ public: undefined, private: FIRST, listed: [0, 1] });
  });
});

describe("a private card closed again while the repo has no page", () => {
  const PROFILE = { $type: PROFILE_COLLECTION, displayName: "Owner" };

  test("moves the head with the profile as it is, so a card still on its way there is refused", async () => {
    const m = await member("private");
    await m.losePage(PROFILE);
    const [head, profile] = [await m.head(), await m.repoRecords(PROFILE_COLLECTION)];
    expect(await m.move("only-me")).toMatchObject({ ok: true });
    // The PDS makes a commit of a write that changes nothing: were it to skip one, nothing would refuse the card.
    expect(await m.head()).not.toBe(head);
    expect(await m.publishLate(head)).toEqual({ ok: false, failure: "conflict" });
    expect(await m.repoRecords(PROFILE_COLLECTION)).toEqual(profile);
    expect(await m.repoRecords(PAGE_COLLECTION)).toEqual([]);
    expect(await m.now()).toMatchObject({ public: undefined, private: FIRST, listed: [0, 1] });
  });

  test("without a profile, a change that read the page is refused since the page went", async () => {
    const m = await member("private");
    const head = await m.head();
    await m.losePage();
    expect(await m.move("only-me")).toMatchObject({ ok: true });
    expect(await m.publishLate(head)).toEqual({ ok: false, failure: "conflict" });
    expect(await m.repoRecords(PAGE_COLLECTION)).toEqual([]);
  });
});
