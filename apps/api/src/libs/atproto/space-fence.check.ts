// The fence of a member's private space (docs/decisions/0024), checked on a real PDS: the page's own code and adapters
// move, edit and lay out a card while the PDS receives a batch late, twice, or without its answer getting back. No lock
// is held, as when a process lost it. The changes are recorded in the Postgres PGHOST names.
//   SPACES_PDS=http://127.0.0.1:2583 SPACES_HANDLE_DOMAIN=.test SPACES_OPEN_SIGN_UP=true \
//     bun run check:fence
// ROUNDS repeats each case. It fails, not skips, without the PDS.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Agent } from "@atproto/api";
import { spacesOf } from "../../domains/account/export.ts";
import type { CardRepo } from "../../domains/page/card-repo.ts";
import { type CardMoves, setCardVisibility } from "../../domains/page/card-visibility.ts";
import { CARD_COLLECTION } from "../../domains/page/public-page.ts";
import { PAGE_COLLECTION, type Visibility } from "../../domains/page/visibility.ts";
import { createPageNarrowings } from "../postgres/page-narrowings.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { agentOf, newAccount } from "./accounts.check.ts";
import { createCardRepo } from "./pds/card-repo.ts";
import type { PdsCall } from "./pds/repo-record.ts";
import { context, findSpace, xrpc } from "./pds/space-client.ts";
import { createMemberRecordsCleanup, createSpaceCardRepo, spaceWrite } from "./pds/space-repo.ts";

const ROUNDS = Number(process.env.ROUNDS ?? 3);
const KEY = "3jzfcijpj2z2a";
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

const card = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });

/** What the network does to the next batch of `method`: keeps it until `deliver`, or loses its answer. */
type Fault = { readonly method: string; readonly loses?: true; reached: () => void; delivery: Promise<number> };

/** One member whose card is private, or public, and one process's own connection to their PDS. */
async function member(start: "private" | "public") {
  const { did } = await newAccount();
  let fault: Fault | undefined;
  const statuses: number[] = [];
  const agent = agentOf(did);
  const fetchHandler = async (path: string, init: RequestInit) => {
    const here = fault;
    if (here === undefined || !path.startsWith(`/xrpc/${here.method}`)) return agent.fetchHandler(path, init);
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
      return { kind: "ok", value: await op(faulty) };
    } catch (error) {
      const { status = 0, error: xrpcError = "" } = error as { status?: number; error?: string };
      return status >= 400 && status < 500
        ? { kind: "rejected", xrpcError, status }
        : { kind: "transient", code: "pds_unavailable" };
    }
  }) as PdsCall;
  const stores = { public: createCardRepo(pdsCall), private: createSpaceCardRepo(pdsCall) };
  const moves: CardMoves = {
    stores,
    files: { read: () => Promise.reject(new Error("no pictures here")) },
    narrowings,
    withdraw: () => Promise.resolve(true),
    now: () => NOW,
  };
  const batch = async (store: "private" | "public", writes: (page: Record<string, unknown> | null) => Writes) => {
    const head = await stores[store].latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const page = await stores[store].loadPage(did);
    if (!page.ok) throw new Error(page.failure);
    return stores[store].applyWrites(did, writes(page.value as Record<string, unknown> | null), head.cid);
  };
  const entry = { uri: `at://${did}/${CARD_COLLECTION}/${KEY}`, visibility: "only-me" };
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
    /** The next batch of `method` is sent and arrives, `times` over, when `deliver` is called. */
    hold(method: string) {
      const [reached, delivery] = [Promise.withResolvers<void>(), Promise.withResolvers<number>()];
      fault = { method, reached: reached.resolve, delivery: delivery.promise };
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
        const text = found.ok ? (found.value as ReturnType<typeof card>).content.text : undefined;
        return { text, listed: listed.length, w: listed[0]?.layout?.w };
      };
      const [closed, open] = [await read("private"), await read("public")];
      return { private: closed.text, public: open.text, listed: [closed.listed, open.listed], w: closed.w };
    },
    stores,
    space: () => findSpace(agent, did),
    erase: () => createMemberRecordsCleanup(pdsCall)(did),
    olderImage: (writes: Writes) =>
      pdsCall(
        context(),
        did,
        async (each: Agent) =>
          xrpc(each, SPACE_BATCH, {
            body: { space: await findSpace(each, did), repo: did, writes: writes.map(spaceWrite) },
          }),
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
      async (_did, type) => (type === "sh.unset.space.private" ? m.space() : undefined),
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
      { op: "create", collection: CARD_COLLECTION, rkey: "3jzfcijpj2z2b", record: card("late words") },
    ]);
    await held.sent;
    expect(await m.erase()).toBe("ok");
    held.deliver();
    expect(await late).toMatchObject({ ok: false });
    for (const collection of ["sh.unset.fence", CARD_COLLECTION, PAGE_COLLECTION])
      expect(await m.stores.private.listRecords(m.did, collection)).toEqual({ ok: true, records: [] });
  },
);

rounds("an older image and this one both work on one space", async () => {
  const m = await member("private");
  const older = [{ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("older image") }] as const;
  expect(await m.olderImage(older)).toMatchObject({ kind: "ok" });
  expect(await m.edit("this image")).toMatchObject({ ok: true });
  expect(await m.olderImage(older)).toMatchObject({ kind: "ok" });
  expect(await m.open()).toMatchObject({ ok: true });
  expect(await m.now()).toMatchObject({ private: undefined, public: "older image" });
});
