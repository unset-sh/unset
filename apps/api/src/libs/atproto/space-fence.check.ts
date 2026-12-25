// The fence of a member's private and audience spaces (docs/decisions/0024), checked on a real PDS: the page's own code
// and adapters move, edit, lay out and publish a card while a batch arrives late, twice, or without its answer. No lock
// is held, as when a process lost it. The changes are recorded in the Postgres PGHOST names.
//   SPACES_PDS=http://127.0.0.1:2583 SPACES_HANDLE_DOMAIN=.test SPACES_OPEN_SIGN_UP=true \
//     bun run check:fence
// ROUNDS repeats each case. It fails, not skips, without the PDS.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Agent } from "@atproto/api";
import { spacesOf } from "../../modules/account/export.ts";
import type { CardRepo } from "../../shared/documents/card-repo.ts";
import { type CardMoves, setCardVisibility } from "../../modules/page/card-visibility.ts";
import { saveOwnedDocuments } from "../../shared/documents/own-documents.ts";
import { IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
import { PAGE_COLLECTION, type Visibility } from "../../shared/documents/visibility.ts";
import { type Audience, AUDIENCE_SPACES } from "../../shared/records/audience.ts";
import { type AudienceStores, publishPage, withdrawAudience } from "../../modules/page/audience-copies.ts";
import { createPageNarrowings } from "../postgres/page-narrowings.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { agentOf, newAccount } from "./accounts.check.ts";
import { createCardRepo } from "./pds/card-repo.ts";
import type { PdsCall } from "./pds/repo-record.ts";
import { applyWrites, context, findSpace } from "./pds/space-client.ts";
import { createMemberRecordsCleanup, createSpaceCardRepo, spaceWrite } from "./pds/space-repo.ts";
import { memberClient } from "./pds/repo-client.ts";

const ROUNDS = Number(process.env.ROUNDS ?? 3);
const KEY = "3jzfcijpj2z2a";
const OTHER = "3jzfcijpj2z2b";
const NOW = "2026-12-22T12:00:00.000Z";
const SPACE_BATCH = "com.atproto.space.applyWrites";
const REPO_BATCH = "com.atproto.repo.applyWrites";
type Writes = Parameters<CardRepo["applyWrites"]>[1];

let postgres: TestPostgres;
let narrowings: CardMoves["narrowings"];
beforeAll(async () => {
  postgres = await startTestPostgres();
  narrowings = createPageNarrowings(await postgres.connectAs(await postgres.migratedDatabase(), "backend"));
}, 60_000);
afterAll(() => postgres?.stop());

/** One black pixel. */
const WEBP = new Uint8Array(Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"));

type CardRecord = ReturnType<typeof card>;
const card = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });

/** What the network does to the next batch of `method` that `picks` names: keeps it until `deliver`, or loses its answer. */
type Fault = {
  readonly method: string;
  readonly picks?: (batch: SentBatch) => boolean;
  readonly loses?: true;
  reached: () => void;
  delivery: Promise<number>;
};
type SentBatch = { readonly space: string; readonly writes: readonly { readonly collection: string }[] };

/** One member whose card is private, at `level`, or public, and one process's own connection to their PDS. */
async function member(start: "private" | "public", level: Visibility = "only-me") {
  const { did } = await newAccount();
  let fault: Fault | undefined;
  const statuses: number[] = [];
  const agent = agentOf(did);
  const fetchHandler = async (path: `/${string}`, init: RequestInit) => {
    const here = fault;
    if (here === undefined || !path.startsWith(`/xrpc/${here.method}`)) return agent.fetchHandler(path, init);
    if (here.picks?.(JSON.parse(init.body as string) as SentBatch) === false) return agent.fetchHandler(path, init);
    fault = undefined;
    here.reached();
    const times = await here.delivery;
    let answer = await agent.fetchHandler(path, init);
    statuses.push(answer.status);
    for (let again = 1; again < times; again += 1) {
      answer = await agent.fetchHandler(path, init);
      statuses.push(answer.status);
    }
    return here.loses === true ? Response.json({ error: "InternalServerError" }, { status: 503 }) : answer;
  };
  const faulty = new Agent({ did, fetchHandler });
  const pdsCall = (async (_context, _did, op) => {
    try {
      return { kind: "ok", value: await op(faulty, memberClient(faulty, did)) };
    } catch (error) {
      const { status = 0, error: xrpcError = "" } = error as { status?: number; error?: string };
      return status >= 400 && status < 500
        ? { kind: "rejected", xrpcError, status }
        : { kind: "transient", code: "pds_unavailable" };
    }
  }) as PdsCall;
  const stores = { public: createCardRepo(pdsCall), private: createSpaceCardRepo(pdsCall) };
  const audiences: AudienceStores = {
    followers: createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.followers),
    friends: createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.friends),
    chosen: createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.chosen),
  };
  const moves: CardMoves = {
    stores,
    files: { read: () => Promise.resolve(WEBP) },
    narrowings,
    withdraw: (owner) => withdrawAudience(owner, audiences),
    expect: () => Promise.resolve(true),
    now: () => NOW,
    held: () => true,
  };
  const batch = async (store: "private" | "public", writes: (page: Record<string, unknown> | null) => Writes) => {
    const head = await stores[store].latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const page = await stores[store].loadPage(did);
    if (!page.ok) throw new Error(page.failure);
    return stores[store].applyWrites(did, writes(page.value as Record<string, unknown> | null), head.cid);
  };
  const entry = { uri: `at://${did}/${CARD_COLLECTION}/${KEY}`, visibility: level };
  const made = await batch(start, () => [
    { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("first words") },
    {
      op: "create",
      collection: PAGE_COLLECTION,
      rkey: "self",
      record: {
        $type: PAGE_COLLECTION,
        createdAt: NOW,
        cards: [start === "private" ? entry : { uri: entry.uri }],
      },
    },
  ]);
  if (!made.ok) throw new Error(made.failure);
  if (start === "private") {
    // A card is private on a page that everyone sees; without one it could not be opened.
    const record = { $type: PAGE_COLLECTION, createdAt: NOW, visibility: "public", cards: [] };
    const paged = await batch("public", () => [{ op: "create", collection: PAGE_COLLECTION, rkey: "self", record }]);
    if (!paged.ok) throw new Error(paged.failure);
  }
  const move = (level: Visibility | null) => setCardVisibility(moves, did, KEY, null, level);
  return {
    did,
    statuses,
    batch,
    open: () => move(null),
    close: () => move("only-me"),
    edit: (text: string) =>
      batch("private", (page) => [
        { op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card(text) },
        { op: "update", collection: PAGE_COLLECTION, rkey: "self", record: page ?? {} },
      ]),
    layOut: (columns: number) =>
      batch("private", (page) => [
        {
          op: "update",
          collection: PAGE_COLLECTION,
          rkey: "self",
          record: { ...page, cards: [{ ...entry, layout: { ...LAYOUT, w: columns } }] },
        },
      ]),
    publish: () =>
      publishPage(did, {
        pages: { cardsLevel: () => Promise.resolve("public") },
        narrowings,
        private: stores.private,
        audiences,
        refuseLate: () => stores.private.refuseLate(did),
        active: () => Promise.resolve(true),
      }),
    /** What is in the audience's space: the text of its card, and how many cards its page names. */
    async copy(audience: Audience) {
      const [card, page] = [await audiences[audience].loadCard(did, KEY), await audiences[audience].loadPage(did)];
      if (!page.ok || (!card.ok && card.failure !== "not_found")) throw new Error("not read back");
      return {
        text: card.ok ? (card.value as CardRecord).content.text : undefined,
        listed: (page.value as { cards: unknown[] } | null)?.cards.length ?? 0,
      };
    },
    /** The next batch of `method`, or the next one `picks` names, is sent and arrives, `times` over, on `deliver`. */
    hold(method: string, picks?: Fault["picks"]) {
      const [reached, delivery] = [Promise.withResolvers<void>(), Promise.withResolvers<number>()];
      fault = { method, ...(picks && { picks }), reached: reached.resolve, delivery: delivery.promise };
      return { sent: reached.promise, deliver: (times = 1) => delivery.resolve(times) };
    },
    loseAnswer(method: string) {
      fault = { method, loses: true, reached: () => undefined, delivery: Promise.resolve(1) };
    },
    /** The text of each copy there is, and how wide the private page lays the card out. */
    async now() {
      const read = async (store: "private" | "public") => {
        const [found, page] = [await stores[store].loadCard(did, KEY), await stores[store].loadPage(did)];
        if (!page.ok || (!found.ok && found.failure !== "not_found")) throw new Error("not read back");
        const listed = (page.value as { cards?: { uri: string; layout?: { w: number } }[] } | null)?.cards ?? [];
        const text = found.ok ? (found.value as CardRecord).content.text : undefined;
        return { text, listed: listed.length, w: listed[0]?.layout?.w };
      };
      const [closed, open] = [await read("private"), await read("public")];
      return { private: closed.text, public: open.text, listed: [closed.listed, open.listed], w: closed.w };
    },
    stores,
    audiences,
    space: () => findSpace(memberClient(agent, did), did),
    /** Another app deletes the page in the audience's space. */
    async emptyElsewhere(audience: Audience) {
      const client = memberClient(agent, did);
      const space = await findSpace(client, did, AUDIENCE_SPACES[audience]);
      if (space === undefined) throw new Error("no such space");
      await applyWrites(client, space, [spaceWrite({ op: "delete", collection: PAGE_COLLECTION, rkey: "self" })]);
      // What refuses the late batch there is not the fence: it updates the page, and the PDS updates none that is gone.
      const record = { $type: PAGE_COLLECTION, createdAt: NOW, cards: [] };
      const update = spaceWrite({ op: "update", collection: PAGE_COLLECTION, rkey: "self", record });
      expect(await applyWrites(client, space, [update]).catch((error: { status?: number }) => error.status)).toBe(400);
    },
    erase: () => createMemberRecordsCleanup(pdsCall)(did),
    olderImage: (writes: Writes) =>
      pdsCall(
        context(),
        did,
        async (_agent, each) => applyWrites(each, (await findSpace(each, did)) ?? "", writes.map(spaceWrite)),
        { idempotent: false },
      ),
  };
}
const LAYOUT = { x: 0, y: 0, w: 1, h: 1 };
type Member = Awaited<ReturnType<typeof member>>;
const PRIVATE_ONLY = { private: "first words", public: undefined, listed: [1, 0] };

const rounds = (name: string, run: () => Promise<void>) =>
  test(
    name,
    async () => {
      for (let round = 0; round < ROUNDS; round += 1) await run();
    },
    30_000 * ROUNDS,
  );

describe("1. a delete of the private copy that arrives late", () => {
  rounds("once the card is closed again", async () => {
    const m = await member("private");
    const held = m.hold(SPACE_BATCH);
    const opening = m.open();
    await held.sent;
    expect(await m.close()).toMatchObject({ ok: true });
    held.deliver();
    expect(await opening).toMatchObject({ ok: false });
    expect(m.statuses).toEqual([400]);
    expect(await m.now()).toMatchObject(PRIVATE_ONLY);
  });
  rounds("between the close's private write and its public delete", async () => {
    const m = await member("private");
    const held = m.hold(SPACE_BATCH);
    const opening = m.open();
    await held.sent;
    const publicDelete = m.hold(REPO_BATCH);
    const closing = m.close();
    await publicDelete.sent;
    held.deliver();
    await opening;
    publicDelete.deliver();
    expect(await closing).toMatchObject({ ok: true });
    expect(await m.now()).toMatchObject(PRIVATE_ONLY);
  });
  rounds("and twice", async () => {
    const m = await member("private");
    const held = m.hold(SPACE_BATCH);
    const opening = m.open();
    await held.sent;
    await m.close();
    held.deliver(2);
    await opening;
    expect(m.statuses).toEqual([400, 400]);
    expect(await m.now()).toMatchObject(PRIVATE_ONLY);
  });
});

describe("2. an edit of the private card that arrives late", () => {
  const after = (name: string, meanwhile: (m: Member) => Promise<unknown>, left: Record<string, unknown>) =>
    rounds(name, async () => {
      const m = await member("private");
      const held = m.hold(SPACE_BATCH);
      const editing = m.edit("late words");
      await held.sent;
      await meanwhile(m);
      held.deliver();
      expect(await editing).toEqual({ ok: false, failure: "conflict" });
      expect(await m.now()).toMatchObject(left);
    });
  after("once the card is public", (m) => m.open(), { private: undefined, public: "first words" });
  after(
    "once it was public and is private again",
    async (m) => {
      await m.open();
      await m.close();
    },
    PRIVATE_ONLY,
  );
  after("over newer words", (m) => m.edit("newer words"), { private: "newer words", public: undefined });
});

rounds("3. a layout that arrives late does not go over the newer one", async () => {
  const m = await member("private");
  const held = m.hold(SPACE_BATCH);
  const older = m.layOut(2);
  await held.sent;
  expect(await m.layOut(3)).toMatchObject({ ok: true });
  held.deliver();
  expect(await older).toEqual({ ok: false, failure: "conflict" });
  expect(await m.now()).toMatchObject({ w: 3 });
});

describe("4. a batch whose answer is lost, and the member's next try", () => {
  rounds("closing", async () => {
    const m = await member("public");
    m.loseAnswer(SPACE_BATCH);
    expect(await m.close()).toMatchObject({ ok: true });
    expect(await m.close()).toMatchObject({ ok: true });
    expect(await m.now()).toMatchObject(PRIVATE_ONLY);
  });
  rounds("opening", async () => {
    const m = await member("private");
    m.loseAnswer(SPACE_BATCH);
    expect(await m.open()).toMatchObject({ ok: true });
    expect(await m.open()).toMatchObject({ ok: true });
    expect(await m.now()).toMatchObject({ private: undefined, public: "first words", listed: [0, 1] });
  });
  rounds("editing", async () => {
    const m = await member("private");
    m.loseAnswer(SPACE_BATCH);
    const saved = await m.edit("new words");
    const stored = await m.stores.private.loadCard(m.did, KEY);
    expect(saved).toMatchObject({ ok: true, records: [{ rkey: KEY, cid: stored.ok ? stored.cid : "" }, {}] });
    expect(await m.now()).toMatchObject({ private: "new words", public: undefined, listed: [1, 0] });
  });
});

/** The batches to the audience's space, or those that carry a card. */
const to = (audience: Audience) => (batch: SentBatch) => batch.space.includes(AUDIENCE_SPACES[audience]);
const withCard = (audience: Audience) => (batch: SentBatch) =>
  to(audience)(batch) && batch.writes.some((write) => write.collection === CARD_COLLECTION);
const NO_COPY = { text: undefined, listed: 0 };

describe.each(["followers", "friends", "chosen"] as const)("a publish to %s that arrives after the close", (level) => {
  const late = async (m: Member, held: ReturnType<Member["hold"]>) => {
    const publishing = m.publish();
    await held.sent;
    expect(await m.close()).toMatchObject({ ok: true });
    expect(await m.publish()).toBe(true);
    held.deliver();
    await publishing;
    expect(await m.now()).toMatchObject(PRIVATE_ONLY);
  };
  rounds("over a copy that was there", async () => {
    const m = await member("private", level);
    expect(await m.publish()).toBe(true);
    expect(await m.copy(level)).toEqual({ text: "first words", listed: 1 });
    await late(m, m.hold(SPACE_BATCH, withCard(level)));
    expect(m.statuses).toEqual([400]);
    expect(await m.copy(level)).toEqual(NO_COPY);
  });
  rounds("with the first copy", async () => {
    const m = await member("private", level);
    await late(m, m.hold(SPACE_BATCH, withCard(level)));
    expect(m.statuses).toEqual([400]);
    expect(await m.copy(level)).toEqual(NO_COPY);
  });
  rounds("with a new copy, after the ones before were taken away", async () => {
    const m = await member("private", level);
    await m.publish();
    expect(await withdrawAudience(m.did, m.audiences)).toBe(true);
    await late(m, m.hold(SPACE_BATCH, withCard(level)));
    expect(m.statuses).toEqual([400]);
    expect(await m.copy(level)).toEqual(NO_COPY);
  });
  rounds("and after another card was shared", async () => {
    const m = await member("private", level);
    const held = m.hold(SPACE_BATCH, withCard(level));
    const publishing = m.publish();
    await held.sent;
    expect(await m.close()).toMatchObject({ ok: true });
    await m.batch("private", (page) => [
      { op: "create", collection: CARD_COLLECTION, rkey: OTHER, record: card("other words") },
      {
        op: "update",
        collection: PAGE_COLLECTION,
        rkey: "self",
        record: {
          ...page,
          cards: [
            ...(page as { cards: unknown[] }).cards,
            { uri: `at://${m.did}/${CARD_COLLECTION}/${OTHER}`, visibility: level },
          ],
        },
      },
    ]);
    expect(await m.publish()).toBe(true);
    held.deliver();
    expect(await publishing).toBe(false);
    expect(await m.copy(level)).toEqual({ text: undefined, listed: 1 });
  });
  rounds("over newer words", async () => {
    const m = await member("private", level);
    await m.publish();
    const held = m.hold(SPACE_BATCH, withCard(level));
    const older = m.publish();
    await held.sent;
    expect(await m.edit("newer words")).toMatchObject({ ok: true });
    expect(await m.publish()).toBe(true);
    held.deliver();
    expect(await older).toBe(false);
    expect(await m.copy(level)).toEqual({ text: "newer words", listed: 1 });
  });
  rounds("to a space that another app has emptied, where the close finds nothing to take away", async () => {
    const m = await member("private", level);
    const held = m.hold(SPACE_BATCH, withCard(level));
    const publishing = m.publish();
    await held.sent;
    // The empty page is there by now. Another app deletes it, and moves no fence.
    await m.emptyElsewhere(level);
    expect(await m.close()).toMatchObject({ ok: true });
    held.deliver();
    expect(await publishing).toBe(false);
    expect(m.statuses).toEqual([400]);
    expect(await m.copy(level)).toEqual(NO_COPY);
  });
  rounds("with the first batch to a space with no page", async () => {
    const m = await member("private", level);
    await late(m, m.hold(SPACE_BATCH, to(level)));
    expect(await m.copy(level)).toEqual(NO_COPY);
  });
});

rounds("a card another app deletes: the save under way is one refused batch, and the next try sends none", async () => {
  const m = await member("private");
  const { cid } = (await m.stores.private.loadCard(m.did, KEY)) as { cid: string };
  let batches = 0;
  const counted: CardRepo = {
    ...m.stores.private,
    applyWrites: (...args) => {
      batches += 1;
      return m.stores.private.applyWrites(...args);
    },
  };
  const save = () => saveOwnedDocuments(counted, m.did, [{ rkey: KEY, cid, text: "newer words" }], NOW);
  const held = m.hold(SPACE_BATCH);
  const saving = save();
  await held.sent;
  expect(await m.olderImage([{ op: "delete", collection: CARD_COLLECTION, rkey: KEY }])).toMatchObject({ kind: "ok" });
  held.deliver();
  const changedElsewhere = { saved: [], conflicts: [{ rkey: KEY, index: 0 }], unsaved: [] };
  expect(await saving).toMatchObject(changedElsewhere);
  expect(m.statuses).toEqual([400]);
  expect(await save()).toMatchObject(changedElsewhere);
  expect(batches).toBe(1);
  expect(await m.close()).toEqual({ ok: false, reason: "not_found" });
  expect(await m.publish()).toBe(true);
});

describe("a batch with one write that cannot be made changes nothing", () => {
  const create = (rkey: string) => ({ op: "create", collection: CARD_COLLECTION, rkey, record: card("new") }) as const;
  const good: Writes = [
    create(OTHER),
    { op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("changed") },
    { op: "delete", collection: PAGE_COLLECTION, rkey: "self" },
  ];
  const bad = {
    "a delete of a record that is gone": [
      { op: "delete", collection: CARD_COLLECTION, rkey: "3jzfcijpj2z2z" },
      "RecordNotFound",
    ],
    "a create of a record that is there": [create(KEY), "RecordAlreadyExists"],
  } as const;
  const everything = async (m: Member) =>
    Promise.all(
      [CARD_COLLECTION, PAGE_COLLECTION, "sh.unset.fence"].map((each) => m.stores.private.listRecords(m.did, each)),
    );
  for (const [what, [write, error]] of Object.entries(bad))
    for (const at of [0, 1, 2, 3])
      rounds(`${what}, after ${at} that can`, async () => {
        const m = await member("private");
        const before = [await everything(m), await m.stores.private.revision(m.did)];
        const answer = await m.olderImage([...good.slice(0, at), write, ...good.slice(at)]);
        expect(answer).toMatchObject({ kind: "rejected", xrpcError: error, status: 400 });
        expect([await everything(m), await m.stores.private.revision(m.did)]).toEqual(before);
      });
  rounds("and without it all of them are made", async () => {
    const m = await member("private");
    expect(await m.olderImage(good)).toMatchObject({ kind: "ok" });
    expect(await m.stores.private.loadPage(m.did)).toEqual({ ok: true, value: null });
    const cards = await m.stores.private.listRecords(m.did, CARD_COLLECTION);
    expect(cards.ok && cards.records.map(({ rkey }) => rkey).toSorted()).toEqual([KEY, OTHER].toSorted());
  });
});

rounds("7. of twenty first batches one lands, and one that comes after later ones is refused", async () => {
  const m = await member("public");
  const head = async () => {
    const read = await m.stores.private.latestCommit(m.did);
    if (!read.ok) throw new Error(read.failure);
    return read.cid;
  };
  const create = (at: string, built: string) =>
    m.stores.private.applyWrites(
      m.did,
      [{ op: "create", collection: CARD_COLLECTION, rkey: `3jzfcijpj2z${at}`, record: card(at) }],
      built,
    );
  const empty = await head();
  const held = m.hold(SPACE_BATCH);
  const late = create("zz", empty);
  await held.sent;
  const keys = [..."abcdefghijklmnopqrst"].map((letter) => `b${letter}`);
  const answers = await Promise.all(keys.map((key) => create(key, empty)));
  expect(answers.filter((each) => each.ok)).toHaveLength(1);
  expect(answers.filter((each) => !each.ok && each.failure === "conflict")).toHaveLength(19);
  expect(await create("cc", await head())).toMatchObject({ ok: true });
  held.deliver();
  expect(await late).toEqual({ ok: false, failure: "conflict" });
});

rounds(
  "a batch still on its way when the account is erased brings nothing back, and an export lists the fence",
  async () => {
    const m = await member("private");
    const exported = await spacesOf(
      async (_did, type) => ({
        spaces: type === "sh.unset.space.private" ? [(await m.space()) ?? ""] : [],
        whole: true,
      }),
      async (_viewer, _space, _repo, collection) => {
        const listed = await m.stores.private.listRecords(m.did, collection);
        return listed.ok ? { ok: true, records: listed.records } : { ok: false, reason: "unavailable" };
      },
      m.did,
    );
    const records = exported.flatMap((space) => (space.available ? space.records : []));
    const fence = records.filter((record) => record.collection === "sh.unset.fence");
    expect(fence.map((record) => record.value)).toEqual([{ $type: "sh.unset.fence" }, { $type: "sh.unset.fence" }]);

    const held = m.hold(SPACE_BATCH);
    const late = m.batch("private", () => [
      { op: "create", collection: CARD_COLLECTION, rkey: OTHER, record: card("late words") },
    ]);
    await held.sent;
    expect(await m.erase()).toBe("ok");
    held.deliver();
    expect(await late).toMatchObject({ ok: false });
    for (const collection of ["sh.unset.fence", CARD_COLLECTION, PAGE_COLLECTION])
      for (const store of [m.stores.private, ...Object.values(m.audiences)])
        expect(await store.listRecords(m.did, collection)).toEqual({ ok: true, records: [] });
  },
);

rounds("a picture is copied between the stores as the version its card names, and no other", async () => {
  const m = await member("private");
  const file = await m.stores.private.uploadPicture(m.did, WEBP);
  if (!file.ok) throw new Error("not uploaded");
  const picture = {
    $type: IMAGE_COLLECTION,
    image: file.file,
    aspectRatio: { width: 1, height: 1 },
    createdAt: NOW,
  };
  const image = { uri: `at://${m.did}/${IMAGE_COLLECTION}/${OTHER}`, cid: await m.stores.private.recordCid(picture) };
  const shows = {
    $type: CARD_COLLECTION,
    content: { $type: "sh.unset.card.pictures", images: [{ image, alt: "" }] },
  };
  expect(
    await m.batch("private", () => [
      { op: "create", collection: IMAGE_COLLECTION, rkey: OTHER, record: picture },
      { op: "update", collection: CARD_COLLECTION, rkey: KEY, record: shows },
    ]),
  ).toMatchObject({ ok: true });
  const published = () => m.stores.public.listRecords(m.did, IMAGE_COLLECTION);

  // Each store lists a picture at the CID the card was written with, so opening and closing it again both work.
  for (let time = 0; time < 2; time += 1) {
    expect(await m.open()).toMatchObject({ ok: true });
    expect(await published()).toMatchObject({ ok: true, records: [{ value: { createdAt: NOW } }] });
    expect(await m.close()).toMatchObject({ ok: true });
    // The page job takes it out of the repo once it was read back from the space (wiring/card-move.check.ts).
    expect(await published()).toMatchObject({ ok: true, records: [{ rkey: OTHER, value: { createdAt: NOW } }] });
    expect(await m.batch("public", () => [{ op: "delete", collection: IMAGE_COLLECTION, rkey: OTHER }])).toMatchObject({
      ok: true,
    });
  }

  const kept = await m.stores.private.listRecords(m.did, IMAGE_COLLECTION);
  if (!kept.ok) throw new Error(kept.failure);
  expect(
    await m.batch("private", () =>
      kept.records.map(({ rkey }) => ({
        op: "update",
        collection: IMAGE_COLLECTION,
        rkey,
        record: { ...picture, createdAt: "2026-12-22T13:00:00.000Z" },
      })),
    ),
  ).toMatchObject({ ok: true });
  expect(await m.open()).toEqual({ ok: false, reason: "two_versions" });
  expect(await published()).toEqual({ ok: true, records: [] });
});

rounds("an older image and this one both work on one space", async () => {
  const m = await member("private");
  const older = [{ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("older image") }] as const;
  expect(await m.olderImage(older)).toMatchObject({ kind: "ok" });
  expect(await m.edit("this image")).toMatchObject({ ok: true });
  expect(await m.olderImage(older)).toMatchObject({ kind: "ok" });
  expect(await m.open()).toMatchObject({ ok: true });
  expect(await m.now()).toMatchObject({ private: undefined, public: "older image" });
});
