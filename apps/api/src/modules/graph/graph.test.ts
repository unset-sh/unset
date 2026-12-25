// Two members asking, answering and ending, over an in-memory stand-in for their private spaces, inboxes and lists.
import { afterEach, describe, expect, jest, setSystemTime, test } from "bun:test";
import { isEnded } from "./ended.ts";
import { fromJson, sh } from "@unset-sh/lexicons";
import { changeTime, inChangeTime, untilStopped } from "../../shared/change-time.ts";
import type { Did } from "../../shared/identity/index.ts";
import { CHOSEN_LIMIT, type GraphPorts, UNREAD } from "./graph.ts";
import friendshipFixtures from "./fixtures/friendship-v1.json";
import { A, B, C, createGraph, type Graph, inboxOf, inPages, underWay, world } from "./test-world.ts";

/** The friend request `from` left `to`, in the form this run of the cases writes, with its id: the old record or its key. */
function requestLeft(spaces: ReadonlyMap<string, unknown>, from: Did, to: Did) {
  const at = `${inboxOf(to)} ${from} `;
  const found = [...spaces].filter(([key]) =>
    ["sh.unset.graph.friendRequest", "sh.unset.friendship.request"].some((type) => key.startsWith(`${at}${type} `)),
  );
  expect(found).toHaveLength(1);
  const [[key, value]] = found as [[string, unknown]];
  const { createdAt, requestId = key.split(" ")[3] } = object(value);
  return { key, createdAt, requestId };
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object") throw new Error("Expected a fixture record");
  return value as Record<string, unknown>;
}

const friendOf = (own: Map<string, unknown>, me: Did, other: Did) =>
  object(own.get(`${me} sh.unset.graph.friend ${other}`));

type World = ReturnType<typeof world>;
/** Whether a record in an inbox tells the other person of an answer, in either form. */
const isAnswer = (key: string) => key.includes("graph.notice") || key.includes("friendship.response");

describe("shared friendship conformance fixtures", () => {
  for (const fixture of friendshipFixtures.cases) {
    test(fixture.name, async () => {
      expect(sh.unset.graph.friend.$safeParse(fromJson(fixture.friend)).success).toBe(true);
      expect(sh.unset.graph.notice.$safeParse(fromJson(fixture.notice)).success).toBe(true);
      const { graph, own, spaces, list } = world();
      own.set(`${A} sh.unset.graph.friend ${B}`, fixture.friend);
      if (fixture.friend.state === "accepted") list(A, "sh.unset.space.friends").add(B);
      spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice fixture`, fixture.notice);
      await graph.sync(A, B);
      const state = await graph.side(A, B, "friend");
      expect(state.ok).toBe(true);
      expect(String(state.ok && state.value)).toBe(fixture.expectedState);
      expect(list(A, "sh.unset.space.friends").has(B)).toBe(fixture.expectedReadAccess);
    });
  }
});

/** A follower's server that does not answer fails no visit: the others go on, and it is asked again half a minute later. */
function expectAskedAgain(visit: Awaited<ReturnType<Graph["reconcile"]>>) {
  expect(visit.ok).toBe(true);
  expect(visit.place).toContain("away");
  expect(visit.againMs).toBeGreaterThan(25_000);
  expect(visit.againMs).toBeLessThanOrEqual(30_000);
}

/** What ending something asks, in order: of whom, and how long that may take. */
function asking({ ports }: ReturnType<typeof world>, away: readonly Did[] = []) {
  const asked: { what: string; of: "own" | "other"; left: number }[] = [];
  const seen = <T>(what: string, did: string, call: () => Promise<T>): Promise<T> => {
    asked.push({ what, of: did === A ? "own" : "other", left: (changeTime()?.deadlineAt ?? 0) - performance.now() });
    return away.includes(did as Did) ? (Promise.resolve({ ok: false, failure: "pds_unreachable" }) as never) : call();
  };
  const ownerOf = (space: string) => space.split("/")[1] ?? "";
  const { own, members, foreign, reader } = ports;
  const graph = createGraph({
    ...ports,
    own: {
      ...own,
      get: (did, collection, rkey) => seen(`get ${collection}`, did, () => own.get(did, collection, rkey)),
      remove: (did, collection, rkey) => seen(`remove ${collection}`, did, () => own.remove(did, collection, rkey)),
    },
    members: {
      ...members,
      remove: (did, type, dids) => seen(`unlist ${type}`, did, () => members.remove(did, type, dids)),
    },
    foreign: {
      create: (did, space, ...rest) =>
        seen(`create ${rest[0]}`, ownerOf(space), () => foreign.create(did, space, ...rest)),
      put: (did, space, ...rest) => seen(`put ${rest[0]}`, ownerOf(space), () => foreign.put(did, space, ...rest)),
      remove: (did, space, ...rest) =>
        seen(`take back ${rest[0]}`, ownerOf(space), () => foreign.remove(did, space, ...rest)),
    },
    reader: {
      ...reader,
      read: (viewer, space, repo, ...rest) =>
        seen(`read ${rest[0]}`, repo, () => reader.read(viewer, space, repo, ...rest)),
    },
  });
  return { graph, asked };
}

describe("a follower whose server is away", () => {
  const START = Date.parse("2026-12-20T12:00:00.000Z");
  const S = 1_000;
  afterEach(() => setSystemTime());

  /** `A` ended their follow of `B`, which `B`'s side has still to hear, and then their server went away. */
  async function left() {
    const w = world();
    const { graph, gone, ports, list } = w;
    await graph.ask(A, B, "follow");
    await graph.ask(C, B, "follow");
    gone.add(B);
    await graph.end(A, B, "follow");
    gone.delete(B);
    const own = ports.own as { get: GraphPorts["own"]["get"] };
    const { get } = own;
    const server = { away: true, asked: [] as number[] };
    own.get = (did, collection, rkey) => {
      if (did !== A) return get(did, collection, rkey);
      server.asked.push((Date.now() - START) / S);
      return server.away ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : get(did, collection, rkey);
    };
    let place: string | undefined;
    setSystemTime(START);
    return {
      ...w,
      server,
      followers: () => [...list(B, "sh.unset.space.followers")].toSorted(),
      /** The graph job's visit `at` seconds after the first; when the next is due, in seconds after the first too. */
      visit: async (at: number, ok = true) => {
        setSystemTime(START + at * S);
        const visit = await graph.reconcile(B, place);
        expect(visit.ok).toBe(ok);
        ({ place } = visit);
        return visit.againMs === undefined ? undefined : at + visit.againMs / S;
      },
    };
  }
  /** When a visit that failed was made again, each time it did: after 30 seconds, then twice as long up to an hour. */
  const DOUBLED = [0, 30, 90, 210, 450, 930, 1_890, 3_810, 7_410, 11_010];

  test("is asked again after twice as long each time, however often the member is visited in between", async () => {
    const { visit, server, followers } = await left();
    for (const [turn, at] of DOUBLED.entries()) {
      const next = DOUBLED[turn + 1];
      if (next === undefined) break;
      expect(await visit(at)).toBe(next);
      // As the follower, or anyone else, has the member visited.
      for (let ask = 1; ask < 20; ask++) expect(await visit(at + ((next - at) * ask) / 20)).toBeCloseTo(next, 3);
    }
    expect(server.asked).toEqual(DOUBLED.slice(0, -1));
    expect(followers()).toEqual([A, C]);
  });

  test("keeps nothing that others did waiting", async () => {
    const { visit, graph, gone, followers } = await left();
    await visit(0);
    gone.add(B);
    await graph.end(C, B, "follow");
    gone.delete(B);
    await visit(1);
    expect(followers()).toEqual([A]);
  });

  test("is off the list at the first time it is asked once it answers", async () => {
    const { visit, server, followers } = await left();
    let at: number | undefined = 0;
    while (at !== undefined && at < 300) at = await visit(at);
    server.away = false;
    expect(at).toBe(450);
    expect(await visit(301)).toBe(450);
    expect(followers()).toEqual([A, C]);
    await visit(450);
    expect(followers()).toEqual([C]);
  });

  test.each([
    ["was let in by a process that died", false],
    ["was let in for a follow that ended meanwhile", true],
  ])("does not fail the visit when they %s", async (_, ends) => {
    const { visit, ports, server, followers, spaces } = await left();
    for (const key of [...spaces.keys()]) if (key.includes(A)) spaces.delete(key);
    const since = await ports.ended.versions(B, A);
    const made = "2026-12-02T00:00:00Z";
    await ports.ended.admitting({ owner: B, person: A, list: "sh.unset.space.followers", made, since });
    if (ends) await ports.ended.begin({ actor: A, other: B, actions: ["unfollow"], askedAt: "2026-12-03T00:00:00Z" });
    for (const each of (await ports.ended.between(A, B)).filter(isEnded)) await ports.ended.clear(each);
    expect(await ports.ended.admissions(B)).toMatchObject([{ stale: ends }]);
    expect(await visit(0)).toBe(30);
    expect(await visit(10)).toBe(30);
    expect(server.asked).toEqual([0]);
    expect(await ports.ended.admissions(B)).toMatchObject([{ stale: ends }]);
    server.away = false;
    expect(await visit(30)).toBeUndefined();
    expect(await ports.ended.admissions(B)).toEqual([]);
    expect(followers()).toEqual([C]);
  });

  test.each([
    ["goes through", true],
    ["fails before it comes to them", false],
  ])("is asked after twice as long, when only a list needs them and the visit in between %s", async (_, ok) => {
    const { visit, ports, server, spaces } = await left();
    for (const key of [...spaces.keys()]) if (key.includes(A)) spaces.delete(key);
    const since = await ports.ended.versions(B, A);
    const made = "2026-12-02T00:00:00Z";
    await ports.ended.admitting({ owner: B, person: A, list: "sh.unset.space.followers", made, since });
    await ports.ended.begin({ actor: A, other: B, actions: ["unfollow"], askedAt: "2026-12-03T00:00:00Z" });
    for (const each of (await ports.ended.between(A, B)).filter(isEnded)) await ports.ended.clear(each);
    expect(await visit(0)).toBe(30);
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const { remove } = members;
    if (!ok) members.remove = () => Promise.resolve({ ok: false, failure: "pds_unreachable" });
    await visit(30, ok);
    members.remove = remove;
    expect(server.asked).toEqual(ok ? [0, 30] : [0]);
    // One that never came to them leaves the wait as it was.
    expect(await visit(90)).toBe(ok ? 210 : 150);
  });

  test("is told of once their server answers, when the notice of their follow was cut off", async () => {
    const { graph, ports, told, visit, server } = await left();
    const { tell } = ports;
    server.away = false;
    await graph.end(A, B, "follow");
    await visit(0);
    told.length = 0;
    Object.assign(ports, { tell: () => new Promise<void>(() => undefined) });
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
    Object.assign(ports, { tell });
    server.away = true;
    expect(await visit(100)).toBe(130);
    expect(told).toEqual([]);
    server.away = false;
    expect(await visit(130)).toBeUndefined();
    expect(told).toEqual([`new_follower ${A} -> ${B}`]);
  });

  test("is no longer waited for once nothing says that they ended anything", async () => {
    const { visit, spaces, server, ports } = await left();
    await visit(0);
    for (const key of [...spaces.keys()]) if (key.includes(A)) spaces.delete(key);
    for (const each of (await ports.ended.between(A, B)).filter(isEnded)) await ports.ended.clear(each);
    expect(await visit(31)).toBeUndefined();
    expect(server.asked).toEqual([0]);
  });
});
describe("ending something with somebody whose server is slow", () => {
  const both = async () => {
    const made = world();
    await made.graph.ask(A, B, "follow");
    await made.graph.ask(B, A, "follow");
    await made.graph.ask(A, B, "friend");
    expect(await made.graph.answer(B, A, true)).toMatchObject({ ok: true });
    await made.graph.reconcile(A);
    return made;
  };
  const endings = [
    ["an unfollow", (graph: ReturnType<typeof world>["graph"]) => graph.end(A, B, "follow")],
    ["an unfriending", (graph: ReturnType<typeof world>["graph"]) => graph.end(A, B, "friend")],
    ["taking a follower off", (graph: ReturnType<typeof world>["graph"]) => graph.removeFollower(A, B)],
    ["a block", (graph: ReturnType<typeof world>["graph"]) => graph.block(A, B)],
  ] as const;

  test.each(endings)("%s asks it for a few seconds at most, after what is the member's own", async (_, end) => {
    const { graph, asked } = asking(await both());
    expect(await inChangeTime(() => end(graph))).toEqual({ ok: true, value: { waiting: false } });
    const others = asked.filter(({ of }) => of === "other");
    expect(others.length).toBeGreaterThan(0);
    for (const { left } of others) expect(left).toBeLessThanOrEqual(3_000);
    const taken = asked.findIndex(
      ({ what, of }) => of === "own" && /^(unlist|remove sh.unset.graph.follow)/.test(what),
    );
    expect(taken).toBeGreaterThanOrEqual(0);
    expect(asked.slice(0, taken).filter(({ of }) => of === "other")).toEqual([]);
    for (const { left } of asked.filter(({ of }) => of === "own")) expect(left).toBeGreaterThan(10_000);
  });

  test("the graph job gives it the time it needs", async () => {
    const made = await both();
    expect(await asking(made, [B]).graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: true } });
    const { graph, asked } = asking(made);
    await untilStopped(new AbortController().signal, 60_000, () => graph.reconcile(A));
    const others = asked.filter(
      ({ of, what }) => of === "other" && !what.startsWith("get") && !what.startsWith("read"),
    );
    expect(others.length).toBeGreaterThan(0);
    for (const { left } of others) expect(left).toBeGreaterThan(10_000);
  });

  test("an unfollow takes the follow away while it does not answer, and it is told later", async () => {
    const made = await both();
    expect(await asking(made, [B]).graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: true } });
    expect(await made.ports.own.get(A, "sh.unset.graph.follow", B)).toEqual({ ok: true, value: null });
    // Whose inbox to clear, should the member delete everything now.
    const deliveries = await made.ports.own.list(A, "sh.unset.graph.delivery");
    const told = deliveries.ok ? deliveries.value.map(({ value }) => value) : [];
    expect(told).toContainEqual(expect.objectContaining({ subject: B, kind: "follow-ended" }));
    expect(await made.graph.reconcile(A)).toMatchObject({ ok: true });
    expect(made.list(B, "sh.unset.space.followers").has(A)).toBe(false);
  });

  test("a follow another app makes while it is told of the end waits for the member's word", async () => {
    const { ports } = await both();
    const newer = { $type: "sh.unset.graph.follow", subject: B, createdAt: "2026-12-03T00:00:00.000Z" };
    const graph = createGraph({
      ...ports,
      foreign: {
        ...ports.foreign,
        put: async (...notice) => {
          await ports.own.put(A, "sh.unset.graph.follow", B, newer);
          return ports.foreign.put(...notice);
        },
      },
    });
    expect(await graph.end(A, B, "follow")).toMatchObject({ ok: true });
    expect(await ports.own.get(A, "sh.unset.graph.follow", B)).toEqual({ ok: true, value: { value: newer } });
    expect(await ports.ended.between(A, B)).toMatchObject([{ action: "unfollow", state: "conflict" }]);
    // It is tried again on a visit, and is over once the record in the way is gone.
    const later = createGraph(ports);
    await later.reconcile(A);
    expect(await ports.ended.between(A, B)).toMatchObject([{ action: "unfollow", state: "conflict" }]);
    await ports.own.remove(A, "sh.unset.graph.follow", B);
    await later.reconcile(A);
    expect(await ports.ended.between(A, B)).toEqual([]);
  });

  test("an ending that throws holds up no other", async () => {
    const { graph: made, ports, list } = world();
    await made.ask(B, A, "friend");
    await made.answer(A, B, true);
    await made.choose(A, C, true);
    let remove: typeof ports.members.remove = () => Promise.resolve({ ok: false, failure: "pds_unreachable" });
    const graph = createGraph({ ...ports, members: { ...ports.members, remove: (...asked) => remove(...asked) } });
    expect(await graph.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: true } });
    expect(await graph.choose(A, C, false)).toEqual({ ok: true, value: { waiting: true } });
    remove = (did, type, dids) =>
      type === "sh.unset.space.friends"
        ? Promise.reject(new Error("not written"))
        : ports.members.remove(did, type, dids);
    await graph.reconcile(A);
    expect([...list(A, "sh.unset.space.chosen")]).toEqual([]);
  });

  test("a friendship from before requests had ids keeps its date when its acceptance is read again", async () => {
    const { graph, ports, spaces, own } = world();
    const [type, at] = ["sh.unset.graph.friend", "2026-12-01T00:00:00Z"];
    own.set(`${A} ${type} ${B}`, { $type: type, subject: B, state: "pending", createdAt: at });
    const notice = { subject: A, kind: "friend-accepted", createdAt: "2099-01-01T00:00:00Z" };
    spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice n`, notice);
    await graph.sync(A, B);
    const first = await ports.own.get(A, type, B);
    expect(first).toMatchObject({ value: { value: { state: "accepted" } } });
    await graph.sync(A, B);
    expect(await ports.own.get(A, type, B)).toEqual(first);
  });

  test("one nobody had seen is told of also when it is ended twice, the first cut off once it was gone", async () => {
    const made = await both();
    const { own, foreign } = made.ports;
    let looks = 0;
    let away = true;
    const graph = createGraph({
      ...made.ports,
      own: {
        ...own,
        get: (did, collection, rkey) =>
          did === A && collection === "sh.unset.graph.follow" && looks++ === 0
            ? Promise.resolve({ ok: true, value: null })
            : own.get(did, collection, rkey),
      },
      foreign: {
        ...foreign,
        remove: (...asked) =>
          away ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : foreign.remove(...asked),
      },
    });
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: true } });
    expect(await own.get(A, "sh.unset.graph.follow", B)).toEqual({ ok: true, value: null });
    expect(made.list(B, "sh.unset.space.followers").has(A)).toBe(false);
    away = false;
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: false } });
    const left = [...made.spaces].filter(([key]) => key.startsWith(`${inboxOf(B)} ${A} sh.unset.graph.notice `));
    expect(left.map(([, value]) => value)).toContainEqual(expect.objectContaining({ kind: "follow-ended" }));
  });

  test("an ending is not mistaken by what the other person says of it meanwhile", async () => {
    const { graph, ports, spaces, own } = world();
    await graph.ask(A, B, "follow");
    const at = String((own.get(`${A} sh.unset.graph.follow ${B}`) as { createdAt: string }).createdAt);
    const notice = { subject: A, kind: "follow-accepted", createdAt: "2099-01-01T00:00:00Z" };
    spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice n`, notice);
    await graph.sync(A, B);
    expect(own.get(`${A} sh.unset.graph.follow ${B}`)).toMatchObject({ createdAt: at });
    // Read before the ask is on record, and the notice is taken in between.
    const { ended } = ports;
    const between = createGraph({
      ...ports,
      ended: {
        ...ended,
        begin: async (ask) => {
          await graph.sync(A, B);
          return ended.begin(ask);
        },
      },
    });
    expect(await between.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: false } });
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
  });

  test("a request accepted under another id while it is being withdrawn is withdrawn", async () => {
    const { graph, ports, spaces, own, list } = world();
    await graph.ask(A, B, "friend");
    const { requestId } = own.get(`${A} sh.unset.graph.friend ${B}`) as { requestId: string };
    const { ended } = ports;
    const between = createGraph({
      ...ports,
      ended: {
        ...ended,
        begin: async (ask) => {
          const says = { kind: "friend-accepted", requestId: "!", peerRequestId: requestId };
          spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice n`, {
            subject: A,
            ...says,
            createdAt: "2099-01-01T00:00:00Z",
          });
          await graph.sync(A, B);
          expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
          return ended.begin(ask);
        },
      },
    });
    expect(await between.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: false } });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(own.get(`${A} sh.unset.graph.friend ${B}`)).toMatchObject({ state: "ended" });
  });

  test("the date of an acceptance is never later than when it was read", async () => {
    const { graph, spaces, own } = world();
    await graph.ask(A, B, "friend");
    const { requestId } = own.get(`${A} sh.unset.graph.friend ${B}`) as { requestId: string };
    for (const createdAt of ["2099-01-01T00:00:00Z", "someday"]) {
      const notice = { subject: A, kind: "friend-accepted", requestId, createdAt };
      spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice n`, notice);
      await graph.sync(A, B);
      const held = own.get(`${A} sh.unset.graph.friend ${B}`) as { state: string; createdAt: string };
      expect(held.state).toBe("accepted");
      expect(held.createdAt.startsWith("2026-12-02T")).toBe(true);
    }
  });

  test("withdrawing ends an approval of a request that crossed and was cut off", async () => {
    const { graph, ports, spaces, list, own } = world();
    await graph.ask(A, B, "friend");
    const crossed = { subject: A, requestId: "!", createdAt: "2026-12-02T00:00:00Z" };
    spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.friendRequest self`, crossed);
    const { reader } = ports;
    let reads = 0;
    const flaky = createGraph({
      ...ports,
      reader: {
        ...reader,
        read: (viewer, space, repo, collection, ...rest) =>
          collection === "sh.unset.graph.friendRequest" && repo === B && ++reads === 2
            ? Promise.resolve({ ok: false, reason: "unavailable" })
            : reader.read(viewer, space, repo, collection, ...rest),
      },
    });
    expect((await flaky.answer(A, B, true, "id:!")).ok).toBe(false);
    expect(await flaky.end(A, B, "friend")).toMatchObject({ ok: true });
    await flaky.reconcile(A);
    expect(await flaky.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(underWay(own, A)).toEqual([]);
    // Both requests are over for the other person too.
    const told = [...spaces].filter(([key]) => key.startsWith(`${inboxOf(B)} ${A} sh.unset.graph.notice`));
    expect(told.map(([, value]) => (value as { requestId: string }).requestId)).toContain("!");
  });

  test.each([
    ["nobody", false],
    ["nobody", true],
    ["followers", false],
    ["followers", true],
    ["anyone", false],
  ] as const)(
    "someone blocked is answered as anybody else who asks (%s may ask, following: %p)",
    async (who, follows) => {
      const answers = [];
      for (const blocked of [false, true]) {
        const { graph, own } = world();
        own.set(`${A} sh.unset.preferences self`, { privacy: { friendRequests: who } });
        if (blocked) await graph.block(A, B);
        if (follows) await graph.ask(B, A, "follow");
        answers.push(await graph.ask(B, A, "friend"));
      }
      expect(answers[1]).toEqual(answers[0]);
    },
  );

  test("someone whose block is not among the records yet is answered as one taken off the followers", async () => {
    const { graph, ports, own } = world();
    own.set(`${A} sh.unset.preferences self`, { privacy: { friendRequests: "followers" } });
    await graph.ask(B, A, "follow");
    const put = ports.own.put.bind(ports.own);
    ports.own.put = (did, ...record) =>
      did === A ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : put(did, ...record);
    expect(await createGraph(ports).block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect(await graph.ask(B, A, "friend")).toEqual({ ok: false, failure: "requests_closed" });
  });

  test("someone who followed before they were blocked is answered as one only taken off the followers", async () => {
    const answers = [];
    for (const end of ["removeFollower", "block"] as const) {
      const { graph, own } = world();
      own.set(`${A} sh.unset.preferences self`, { privacy: { friendRequests: "followers" } });
      await graph.ask(B, A, "follow");
      expect((await graph[end](A, B)).ok).toBe(true);
      const early = await graph.ask(B, A, "friend");
      await graph.sync(B, A);
      const told = await graph.ask(B, A, "friend");
      await graph.ask(B, A, "follow");
      answers.push([early, told, await graph.ask(B, A, "friend")]);
    }
    const closed = { ok: false as const, failure: "requests_closed" as const };
    expect(answers[0]).toEqual([
      closed,
      closed,
      { ok: true, value: { state: "pending", friendship: expect.any(String) as string } },
    ]);
    expect(answers[1]).toEqual(answers[0] ?? []);
  });

  test("a follow another app makes while the end is being noted is not deleted", async () => {
    const { ports } = await both();
    const newer = { $type: "sh.unset.graph.follow", subject: B, createdAt: "2026-12-03T00:00:00.000Z" };
    const { own } = ports;
    const graph = createGraph({
      ...ports,
      own: {
        ...own,
        put: async (did, collection, rkey, record) => {
          const kept = await own.put(did, collection, rkey, record);
          if (collection === "sh.unset.graph.delivery") await own.put(A, "sh.unset.graph.follow", B, newer);
          return kept;
        },
      },
    });
    expect(await graph.end(A, B, "follow")).toMatchObject({ ok: true });
    expect(await own.get(A, "sh.unset.graph.follow", B)).toEqual({ ok: true, value: { value: newer } });
    expect(await ports.ended.between(A, B)).toMatchObject([{ action: "unfollow", state: "conflict" }]);
  });

  test("a follow that is gone right before it is deleted is not deleted, and the rest is done", async () => {
    const { ports, list } = await both();
    const { own } = ports;
    const deleted: string[] = [];
    const graph = createGraph({
      ...ports,
      own: {
        ...own,
        put: async (did, collection, rkey, record) => {
          const kept = await own.put(did, collection, rkey, record);
          if (collection === "sh.unset.graph.delivery") await own.remove(A, "sh.unset.graph.follow", B);
          return kept;
        },
        remove: (did, collection, rkey) => {
          deleted.push(collection);
          return own.remove(did, collection, rkey);
        },
      },
    });
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: false } });
    expect(deleted).not.toContain("sh.unset.graph.follow");
    expect(list(B, "sh.unset.space.followers").has(A)).toBe(false);
  });

  test("one nobody had seen is told of also when it is ended again before that is noted", async () => {
    const made = await both();
    const { own, ended } = made.ports;
    let looks = 0;
    const graph = createGraph({
      ...made.ports,
      isElsewhere: () => Promise.resolve(true),
      own: {
        ...own,
        get: (did, collection, rkey) =>
          did === A && collection === "sh.unset.graph.follow" && looks++ === 0
            ? Promise.resolve({ ok: true, value: null })
            : own.get(did, collection, rkey),
        put: async (did, collection, rkey, record) => {
          if (collection === "sh.unset.graph.delivery")
            await ended.begin({
              actor: A,
              other: B,
              askedAt: made.ports.now(),
              actions: ["unfollow"],
              records: { unfollow: null },
            });
          return own.put(did, collection, rkey, record);
        },
      },
    });
    await graph.end(A, B, "follow");
    expect(await own.get(A, "sh.unset.graph.follow", B)).toEqual({ ok: true, value: null });
    expect((await made.graph.reconcile(A)).ok).toBe(true);
    expect(made.list(B, "sh.unset.space.followers").has(A)).toBe(false);
  });

  test("a follow another app makes while one made here is taken back is not deleted", async () => {
    const { ports } = world();
    const newer = { $type: "sh.unset.graph.follow", subject: B, createdAt: "2026-12-03T00:00:00.000Z" };
    const graph = createGraph({
      ...ports,
      members: {
        ...ports.members,
        add: async () => {
          await ports.own.put(A, "sh.unset.graph.follow", B, newer);
          return { ok: false, failure: "pds_unreachable" };
        },
      },
    });
    expect((await graph.ask(A, B, "follow")).ok).toBe(false);
    expect(await ports.own.get(A, "sh.unset.graph.follow", B)).toEqual({ ok: true, value: { value: newer } });
  });

  test("a follow nobody had seen when it was ended is told of later too", async () => {
    const made = await both();
    const { own } = made.ports;
    let looks = 0;
    const late = {
      ...made,
      ports: {
        ...made.ports,
        own: {
          ...own,
          get: ((did, collection, rkey) =>
            did === A && collection === "sh.unset.graph.follow" && looks++ === 0
              ? Promise.resolve({ ok: true, value: null })
              : own.get(did, collection, rkey)) as GraphPorts["own"]["get"],
        },
      },
    };
    expect(await asking(late, [B]).graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: true } });
    expect(await own.get(A, "sh.unset.graph.follow", B)).toEqual({ ok: true, value: null });
    expect(await made.graph.reconcile(A)).toMatchObject({ ok: true });
    expect(made.list(B, "sh.unset.space.followers").has(A)).toBe(false);
  });
});

describe("follows", () => {
  test("anyone may follow: the follow is made at once, on the followed member's list too", async () => {
    const { graph, list, told } = world();
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "accepted" });
    expect(told).toEqual([`new_follower ${A} -> ${B}`]);
    const inbox = await graph.inbox(B);
    expect(inbox.ok && inbox.value.requests).toEqual([]);
  });

  test("a follow made as its request's time runs out is announced all the same", async () => {
    const { graph, told, ports } = world();
    const own = ports.own as { get: GraphPorts["own"]["get"] };
    const { get } = own;
    own.get = async (did, collection, rkey) => {
      // Asked only for the notice, of a server that is slower than what is left of the request.
      if (collection === "sh.unset.graph.mute") await Bun.sleep(40);
      if (changeTime()?.deadline.aborted) return { ok: false, failure: "pds_unreachable" };
      return get(did, collection, rkey);
    };
    expect(await inChangeTime(() => graph.ask(A, B, "follow"), 20)).toEqual({ ok: true, value: { state: "accepted" } });
    await Bun.sleep(150);
    expect(told).toEqual([`new_follower ${A} -> ${B}`]);
  });

  test("unfollowing takes the follower off the list at once", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "follow");
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: false } });
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "none" });
  });

  test.each<[string, (graph: ReturnType<typeof world>["graph"]) => Promise<unknown>]>([
    ["stopped following", (graph) => graph.end(A, B, "follow")],
    ["took off their followers", (graph) => graph.removeFollower(A, B)],
    [
      "blocked for a while",
      async (graph) => {
        await graph.block(A, B);
        await graph.unblock(A, B);
      },
    ],
  ])("someone they %s and left a notice for is still named in the member's own records", async (_how, end) => {
    const { graph, own, spaces } = world();
    await graph.ask(A, B, "follow");
    await graph.ask(B, A, "follow");
    await end(graph);
    if (own.has(`${A} sh.unset.graph.follow ${B}`)) await graph.end(A, B, "follow");
    const left = [...spaces.keys()].filter((at) => at.startsWith(`${inboxOf(B)} ${A} `));
    expect(left.length).toBeGreaterThan(0);
    // What deleting everything unset saved finds the inbox by (libs/atproto/pds/space-repo.ts `clearInboxes`).
    const naming = () =>
      [...own].filter(
        ([at, value]) =>
          at.startsWith(`${A} sh.unset.graph.delivery `) && (value as { subject?: string }).subject === B,
      );
    expect(naming()).toHaveLength(left.length);
    // Nothing is left to send for it, so the graph job drops none and asks for no visit soon.
    expect(await graph.reconcile(A)).not.toMatchObject({ value: null });
    expect(naming()).toHaveLength(left.length);
  });

  test("a member whose grant ended cannot be followed, never ending the caller's session, and can still be unfollowed", async () => {
    const { graph, list, gone } = world();
    await graph.ask(A, B, "follow");
    gone.add(C);
    expect(await graph.ask(A, C, "follow")).toEqual({ ok: false, failure: "inbox_missing" });
    gone.add(B);
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: false } });
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "none" });
    gone.delete(B);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
  });

  test("a member whose account is inactive cannot be followed, as one who is no member here, and hears nothing of it", async () => {
    const { graph, list, own, told, inactive } = world();
    inactive.add(B);
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: false, failure: "inbox_missing" });
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(told).toEqual([]);
    inactive.delete(B);
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
  });

  test("a follow made while blocked looks made, and lets nobody in after the unblock until they follow anew", async () => {
    const { graph, list, told } = world();
    await graph.block(B, A);
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "accepted" });
    await graph.unblock(B, A);
    for (const did of [A, B, A, B]) await graph.reconcile(did);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "accepted" });
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(told).toEqual([]);
    await graph.end(A, B, "follow");
    await graph.ask(A, B, "follow");
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    expect(told).toEqual([`new_follower ${A} -> ${B}`]);
  });

  test("nobody follows someone they blocked", async () => {
    const { graph, own, list } = world();
    await graph.block(A, B);
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: false, failure: "blocked" });
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    await graph.unblock(A, B);
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
  });

  test.each(["before the block", "while blocked", "while blocked, by a clock that is ahead"])(
    "a friend request made %s stays unanswered after the unblock, until the asker asks anew",
    async (when) => {
      const { graph, told, own, ports } = world();
      const ahead = createGraph({ ...ports, now: () => "2026-12-02T00:30:00.000Z" });
      if (when === "before the block") await graph.ask(A, B, "friend");
      await graph.block(B, A);
      const asking = when.endsWith("ahead") ? ahead : graph;
      if (when !== "before the block")
        expect(await asking.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
      // The asker's own visit sends what waits on their side, blocked or not.
      await graph.reconcile(A);
      const { requestId } = friendOf(own, A, B);
      await graph.unblock(B, A);
      const nothing = async () => {
        expect(await graph.inbox(B)).toMatchObject({ ok: true, value: { requests: [] } });
        expect(await graph.answer(B, A, true)).toEqual({ ok: false, failure: "friendship_changed" });
        expect(told).toEqual([]);
        // To the asker it looks like one that was not answered yet.
        expect(friendOf(own, A, B)).toMatchObject({ state: "pending", requestId });
      };
      await nothing();
      for (const did of [A, B, A, B]) await graph.reconcile(did);
      expect(await graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
      await nothing();
      const later = createGraph({ ...ports, now: () => "2026-12-02T01:00:00.000Z" });
      await later.end(A, B, "friend");
      await later.ask(A, B, "friend");
      const inbox = await later.inbox(B);
      expect(inbox.ok && inbox.value.requests.length).toBe(1);
      expect(told).toEqual([`friend_request ${A} -> ${B}`]);
      expect(await later.answer(B, A, true)).toEqual({ ok: true, value: undefined });
    },
  );

  test("a request dated ahead, unread while its server was away at the unblock, stays answered once it is back", async () => {
    const w = world();
    const at = (time: string, ports = w.ports) => createGraph({ ...ports, now: () => `2026-12-02T${time}.000Z` });
    await w.graph.block(B, A);
    await at("00:30:00").ask(A, B, "friend");
    const reader = w.ports.reader;
    const away: GraphPorts = {
      ...w.ports,
      own: {
        ...w.ports.own,
        get: (did, ...at) =>
          did === A ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : w.ports.own.get(did, ...at),
      },
      reader: { ...reader, read: () => Promise.resolve({ ok: false, reason: "unavailable" }) },
    };
    expect((await at("00:01:00", away).unblock(B, A)).ok).toBe(true);
    const requests = async (time: string) => {
      const inbox = await at(time).inbox(B);
      if (!inbox.ok) throw new Error(inbox.failure);
      return inbox.value.requests.length;
    };
    await at("00:02:00").reconcile(A);
    expect(await at("00:02:00").answer(B, A, true)).toEqual({ ok: false, failure: "friendship_changed" });
    expect(await requests("00:02:00")).toBe(0);
    expect(w.told).toEqual([]);
    // Also once the time it gives has come.
    expect(await requests("00:40:00")).toBe(0);
    // Asked anew, by the same clock, it is shown.
    await at("00:31:00").end(A, B, "friend");
    await at("00:32:00").ask(A, B, "friend");
    expect(await requests("00:03:00")).toBe(1);
  });

  /** A and B are friends, follow each other and A chose B; then another app writes A's block. */
  async function blockedElsewhere(halfWay: boolean) {
    const w = world();
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, true);
    await w.graph.reconcile(A);
    await w.graph.ask(A, B, "follow");
    await w.graph.ask(B, A, "follow");
    await w.graph.choose(A, B, true);
    const lists = () => ["followers", "friends", "chosen"].filter((each) => w.list(A, `sh.unset.space.${each}`).has(B));
    expect(lists()).toEqual(["followers", "friends", "chosen"]);
    const createdAt = "2026-12-02T00:00:30.000Z";
    w.own.set(`${A} sh.unset.graph.block ${B}`, { $type: "sh.unset.graph.block", subject: B, createdAt });
    // A repair that stopped once B was off the lists.
    if (halfWay) for (const each of lists()) w.list(A, `sh.unset.space.${each}`).delete(B);
    return { ...w, lists };
  }

  test.each([
    ["before anything was repaired", false],
    ["after a repair that stopped at the lists", true],
  ])("lifting a block another app made, %s, ends what the block ends first", async (_when, halfWay) => {
    const { graph, own, list, lists, chat } = await blockedElsewhere(halfWay);
    expect(await graph.unblock(A, B)).toEqual({ ok: true, value: undefined });
    // Not told of a block that is over by then.
    expect(chat).toEqual([`${A} unignores ${B}`]);
    expect(own.has(`${A} sh.unset.graph.block ${B}`)).toBe(false);
    for (const did of [A, B, A, B]) expect((await graph.reconcile(did)).ok).toBe(true);
    expect(lists()).toEqual([]);
    expect(friendOf(own, A, B)).toMatchObject({ state: "ended" });
    expect(friendOf(own, B, A)).toMatchObject({ state: "ended" });
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "none" });
  });

  test("a block stays when what it ends cannot be ended", async () => {
    const { graph, ports, own, lists } = await blockedElsewhere(true);
    const put = ports.own.put.bind(ports.own);
    const failing = createGraph({
      ...ports,
      own: {
        ...ports.own,
        put: (did, collection, ...rest) =>
          collection === "sh.unset.graph.friend"
            ? Promise.resolve({ ok: false, failure: "pds_unreachable" })
            : put(did, collection, ...rest),
      },
    });
    expect((await failing.unblock(A, B)).ok).toBe(false);
    expect(own.has(`${A} sh.unset.graph.block ${B}`)).toBe(true);
    expect(await graph.safety(A, B)).toEqual({ ok: true, value: { blocked: true, muted: false } });
    expect((await graph.unblock(A, B)).ok).toBe(true);
    for (const did of [A, B, A, B]) await graph.reconcile(did);
    expect(lists()).toEqual([]);
  });

  test("an acceptance left in the journal when another app blocks lets nobody in after the unblock", async () => {
    const { graph, own, list } = world();
    await graph.ask(B, A, "friend");
    const { requestId } = friendOf(own, B, A);
    const job = { subject: B, kind: "friend-accepted", createdAt: "2026-12-02T00:00:20.000Z", requestId };
    own.set(`${A} sh.unset.graph.delivery kept`, { $type: "sh.unset.graph.delivery", ...job, responseTo: requestId });
    const createdAt = "2026-12-02T00:00:30.000Z";
    own.set(`${A} sh.unset.graph.block ${B}`, { $type: "sh.unset.graph.block", subject: B, createdAt });
    expect((await graph.unblock(A, B)).ok).toBe(true);
    for (const did of [A, B, A, B]) await graph.reconcile(did);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
  });

  test("lifting a block that is not there answers no request", async () => {
    const { graph } = world();
    await graph.ask(A, B, "friend");
    expect((await graph.unblock(B, A)).ok).toBe(true);
    const inbox = await graph.inbox(B);
    expect(inbox.ok && inbox.value.requests.length).toBe(1);
  });

  test("a block is lifted while the other person's server is away", async () => {
    const w = world();
    await w.graph.block(B, A);
    const away = () => Promise.resolve({ ok: false as const, reason: "unavailable" as const });
    const graph = createGraph({ ...w.ports, reader: { ...w.ports.reader, read: away, list: away } });
    expect((await graph.unblock(B, A)).ok).toBe(true);
    expect(await graph.safety(B, A)).toEqual({ ok: true, value: { blocked: false, muted: false } });
  });

  test("a follow request of an older version is not approved, nor is anything kept about its sender", async () => {
    const { graph, own, spaces, list, told, ports } = world();
    const request = { $type: "sh.unset.graph.followRequest", subject: B, createdAt: "2026-12-01T00:00:00.000Z" };
    spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.followRequest self`, request);
    expect(await graph.inbox(B)).toEqual({ ok: true, value: { requests: [], notices: [] } });
    const visit = await graph.reconcile(B);
    expect(visit).toEqual({ ok: true, value: "[[],[]]" });
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect([...own.keys()]).toEqual([]);
    expect([...spaces.keys()]).toEqual([`${inboxOf(B)} ${A} sh.unset.graph.followRequest self`]);
    expect(told).toEqual([]);
    // One that cannot be read holds nothing up either.
    const reader = ports.reader as { read: GraphPorts["reader"]["read"] };
    const read = reader.read;
    reader.read = async (...args) =>
      args[3] === "sh.unset.graph.followRequest" ? { ok: false, reason: "unavailable" } : read(...args);
    expect(await graph.reconcile(B)).toEqual(visit);
    // Following again needs no answer.
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
  });

  test("an unblock brings back no follower from before the block, whatever their own record still says", async () => {
    const { graph, list, told, spaces, own } = world();
    await graph.ask(A, B, "follow");
    told.length = 0;
    await graph.block(B, A);
    // They have not read that it ended, or the notice was lost.
    spaces.clear();
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(true);
    await graph.unblock(B, A);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(told).toEqual([]);
    // Nor when they were taken off first, and blocked later.
    await graph.ask(A, B, "follow");
    await graph.removeFollower(B, A);
    spaces.clear();
    await graph.block(B, A);
    await graph.unblock(B, A);
    for (const did of [A, B, A, B]) await graph.reconcile(did);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    // They may follow again themselves.
    await graph.ask(A, B, "follow");
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
  });

  test("an unblock with nothing asked while blocked adds no one", async () => {
    const { graph, list, told } = world();
    await graph.block(B, A);
    await graph.unblock(B, A);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(told).toEqual([]);
  });
});

describe("friendships", () => {
  /** A's friendship with B as A's visit finds it: B accepted, the notice is gone, and A's list fails once. */
  async function halfWay() {
    const w = world();
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, true);
    for (const key of [...w.spaces.keys()]) if (isAnswer(key)) w.spaces.delete(key);
    const members = w.ports.members as { add: GraphPorts["members"]["add"] };
    const add = members.add;
    members.add = () => Promise.resolve({ ok: false, failure: "pds_unreachable" });
    expect((await w.graph.reconcile(A)).ok).toBe(false);
    members.add = add;
    expect(friendOf(w.own, A, B)).toMatchObject({ state: "accepted" });
    const friends = w.list(A, "sh.unset.space.friends");
    expect([...friends]).toEqual([]);
    return { ...w, friends };
  }

  test("a friend whose place on the list failed after the record was written gets it on the next visit", async () => {
    const { graph, friends } = await halfWay();
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect([...friends]).toEqual([B]);
  });

  test.each([
    ["the member blocked", (w: World) => w.graph.block(A, B)],
    [
      "the member blocked and unblocked",
      async (w: World) => {
        await w.graph.block(A, B);
        await w.graph.unblock(A, B);
      },
    ],
    ["who blocked the member", (w: World) => w.graph.block(B, A)],
    ["the member unfriended", (w: World) => w.graph.end(A, B, "friend")],
    ["who unfriended the member", (w: World) => w.graph.end(B, A, "friend")],
  ] as const)("nobody %s is put back on the friends list", async (_who, act) => {
    const w = await halfWay();
    await act(w);
    for (const did of [A, B, A, B]) {
      await w.graph.reconcile(did);
      expect([...w.friends]).toEqual([]);
    }
  });

  test.each(["friend", "block"] as const)(
    "nobody is put back while the member's own server cannot write down that it is over (%s)",
    async (what) => {
      const { graph, ports, friends } = await halfWay();
      const put = ports.own.put.bind(ports.own);
      ports.own.put = () => Promise.resolve({ ok: false, failure: "failed" });
      await (what === "block" ? graph.block(A, B) : graph.end(A, B, "friend"));
      await graph.reconcile(A);
      expect([...friends]).toEqual([]);
      ports.own.put = put;
      await graph.reconcile(A);
      expect([...friends]).toEqual([]);
      expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    },
  );

  test("a block another app made and lifted leaves no friend behind", async () => {
    const { graph, own, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.reconcile(A);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
    own.set(`${A} sh.unset.graph.block ${B}`, { $type: "sh.unset.graph.block", subject: B });
    await graph.reconcile(A);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    own.delete(`${A} sh.unset.graph.block ${B}`);
    for (const did of [A, B, A, B]) await graph.reconcile(did);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
  });

  test("whoever is on the friends list without a friendship is taken off", async () => {
    const { graph, list } = world();
    list(A, "sh.unset.space.friends").add(C);
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
  });

  test("asking whether a request was accepted holds no lock: a block goes through, and wins", async () => {
    const w = world();
    const queues = new Map<Did, Promise<unknown>>();
    const own = { ...w.ports.own };
    let answer: () => void = () => undefined;
    let asked: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (asked = resolve));
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const graph = createGraph({
      ...w.ports,
      own: {
        ...own,
        get: async (did, collection, rkey) => {
          const read = await own.get(did, collection, rkey);
          if (did !== B || collection !== "sh.unset.graph.friend") return read;
          asked();
          await slow;
          return read;
        },
      },
      serialize: (did, work) => {
        const turn = (queues.get(did) ?? Promise.resolve()).then(work, work);
        queues.set(did, turn);
        return turn;
      },
    });
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, true);
    for (const key of [...w.spaces.keys()]) if (isAnswer(key)) w.spaces.delete(key);
    const visit = graph.reconcile(A);
    await reached;
    // Of someone else: ending what is between A and B asks B's server itself.
    expect(await Promise.race([graph.block(A, C), Bun.sleep(300).then(() => "stuck")])).toMatchObject({ ok: true });
    const blocking = w.graph.block(A, B);
    await blocking;
    answer();
    await visit;
    expect([...w.list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(await w.graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
  });

  test.each(["the asker's next visit", "asking again"])(
    "an acceptance whose notice was lost reaches the asker by %s",
    async (by) => {
      const { graph, list, spaces } = world();
      await graph.ask(A, B, "friend");
      expect((await graph.answer(B, A, true)).ok).toBe(true);
      for (const key of [...spaces.keys()]) if (isAnswer(key)) spaces.delete(key);
      expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
      if (by === "asking again")
        expect(await graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "accepted" } });
      else await graph.reconcile(A);
      expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
      expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
    },
  );

  test.each(["ends the friendship", "blocks the asker"])(
    "someone who %s while the asker's side reads of the acceptance is not let in",
    async (act) => {
      const { graph, list, spaces, ports } = world();
      await graph.ask(A, B, "friend");
      await graph.answer(B, A, true);
      for (const key of [...spaces.keys()]) if (isAnswer(key)) spaces.delete(key);
      const own = ports.own as { get: GraphPorts["own"]["get"] };
      const get = own.get;
      own.get = async (did, collection, rkey) => {
        const read = await get(did, collection, rkey);
        if (did === B && collection === "sh.unset.graph.friend") {
          own.get = get;
          await (act === "blocks the asker" ? graph.block(B, A) : graph.end(B, A, "friend"));
        }
        return read;
      };
      await graph.ask(A, B, "friend");
      expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
      expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    },
  );

  test("a request nobody accepted stays waiting, also when the other side ended an earlier friendship", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.end(B, A, "friend");
    for (const did of [A, B]) await graph.reconcile(did);
    expect(await graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    for (const did of [A, B, A]) await graph.reconcile(did);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
  });

  test("of two crossed requests, ending the friendship one led to leaves nothing of the other to accept", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "friend");
    await graph.ask(B, A, "friend");
    expect((await graph.answer(A, B, true)).ok).toBe(true);
    // B has not read that A accepted.
    expect((await graph.end(B, A, "friend")).ok).toBe(true);
    expect((await graph.answer(B, A, true)).ok).toBe(false);
    for (const did of [A, B, A, B]) await graph.reconcile(did);
    expect(await graph.inbox(B)).toMatchObject({ ok: true, value: { requests: [] } });
    for (const [me, other] of [
      [A, B],
      [B, A],
    ] as const) {
      expect(await graph.side(me, other, "friend")).toEqual({ ok: true, value: "none" });
      expect([...list(me, "sh.unset.space.friends")]).toEqual([]);
    }
    // A new request is a new one.
    expect(await graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    expect((await graph.answer(B, A, true)).ok).toBe(true);
  });

  test("a request withdrawn while its acceptance is being written lets nobody in", async () => {
    const { graph, list, ports } = world();
    await graph.ask(A, B, "friend");
    const own = ports.own as { put: GraphPorts["own"]["put"] };
    const put = own.put;
    own.put = async (did, collection, ...rest) => {
      const kept = await put(did, collection, ...rest);
      if (did === B && collection === "sh.unset.graph.delivery") {
        own.put = put;
        expect((await graph.end(A, B, "friend")).ok).toBe(true);
      }
      return kept;
    };
    expect((await graph.answer(B, A, true)).ok).toBe(false);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
  });

  test("both sides admit each other once accepted, and an old notice never ends a new friendship", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.inbox(A);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([A]);
    await graph.end(A, B, "friend");
    await graph.inbox(B);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    await graph.ask(B, A, "friend");
    await graph.answer(A, B, true);
    await graph.inbox(B);
    await graph.inbox(B);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([A]);
    expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "accepted" });
  });

  test("a declined request quietly goes back to unasked on the asker's side, and a newer one is kept", async () => {
    const { graph, told } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, false);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
    const read = await graph.inbox(A);
    expect(read.ok && read.value.notices).toEqual([]);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect(told.filter((line) => line.endsWith(`-> ${A}`))).toEqual([]);
    await graph.ask(A, B, "friend");
    await graph.inbox(A);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
  });

  test("people are chosen and dropped one at a time, so changes at once keep each other; never the member", async () => {
    const { graph } = world();
    expect(await graph.choose(A, A, true)).toEqual({ ok: false, failure: "self" });
    await Promise.all([graph.choose(A, B, true), graph.choose(A, C, true)]);
    expect(await graph.chosen(A)).toEqual({ ok: true, value: [B, C] });
    await Promise.all([graph.choose(A, C, false), graph.choose(A, C, false)]);
    expect(await graph.chosen(A)).toEqual({ ok: true, value: [B] });
  });

  test("no one blocked is chosen, and at most CHOSEN_LIMIT people are", async () => {
    const { graph, list } = world();
    await graph.block(A, B);
    expect(await graph.choose(A, B, true)).toEqual({ ok: false, failure: "blocked" });
    const chosen = list(A, "sh.unset.space.chosen");
    for (let at = 0; at < CHOSEN_LIMIT; at += 1) chosen.add(`did:plc:${String(at).padStart(24, "0")}`);
    expect(await graph.choose(A, C, true)).toEqual({ ok: false, failure: "chosen_full" });
    expect((await graph.choose(A, `did:plc:${"0".repeat(24)}` as Did, true)).ok).toBe(true);
    expect((await graph.choose(A, `did:plc:${"0".repeat(24)}` as Did, false)).ok).toBe(true);
    expect((await graph.choose(A, C, true)).ok).toBe(true);
    expect(chosen.size).toBe(CHOSEN_LIMIT);
  });
});

describe("blocks and mutes", () => {
  test("blocking ends both sides, bars the inbox and hides the account's requests; unblocking keeps them ended", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.ask(B, A, "follow");
    await graph.inbox(A);
    await graph.inbox(B);
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: false } });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    expect([...list(A, "sh.unset.space.followers")]).toEqual([]);
    expect([...list(A, "barred")]).toEqual([B]);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    await graph.inbox(B);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    expect(await graph.side(B, A, "follow")).toEqual({ ok: true, value: "none" });
    await graph.ask(B, A, "friend");
    const inbox = await graph.inbox(A);
    expect(inbox.ok && inbox.value.requests).toEqual([]);
    expect(await graph.safety(A, B)).toEqual({ ok: true, value: { blocked: true, muted: false } });
    await graph.unblock(A, B);
    expect(await graph.safety(A, B)).toEqual({ ok: true, value: { blocked: false, muted: false } });
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
  });

  test("blocking someone the member follows takes the member off their followers too", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "follow");
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    await graph.block(A, B);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
  });

  test("a block takes the other person off every list before anyone else's server is asked anything", async () => {
    const { graph, ports, list } = world();
    await graph.ask(B, A, "follow");
    await graph.ask(B, A, "friend");
    await graph.answer(A, B, true);
    await graph.choose(A, B, true);
    const lists = () => ["followers", "friends", "chosen"].filter((each) => list(A, `sh.unset.space.${each}`).has(B));
    expect(lists()).toEqual(["followers", "friends", "chosen"]);
    const seen: string[] = [];
    const [foreign, notices] = [ports.foreign, ports] as unknown as [
      { put: GraphPorts["foreign"]["put"] },
      { untell: NonNullable<GraphPorts["untell"]> },
    ];
    const { put } = foreign;
    const { untell } = notices;
    foreign.put = (...args) => {
      seen.push(...lists());
      return put(...args);
    };
    // Whom it names is looked up at their own domain.
    notices.untell = (...args) => {
      seen.push(...lists());
      return untell(...args);
    };
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: false } });
    expect(seen).toEqual([]);
    expect(await graph.reconcile(B)).toMatchObject({ ok: true });
    expect(await graph.side(B, A, "follow")).toEqual({ ok: true, value: "none" });
  });

  test("a block that stopped once the follower was off the list still tells them when it is finished", async () => {
    const { graph, ports, list } = world();
    await graph.ask(B, A, "follow");
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const { remove } = members;
    members.remove = async (did, type, dids) =>
      type === "sh.unset.space.friends" ? { ok: false, failure: "pds_unreachable" } : remove(did, type, dids);
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect([...list(A, "sh.unset.space.followers")]).toEqual([]);
    members.remove = remove;
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect(await graph.side(B, A, "follow")).toEqual({ ok: true, value: "none" });
  });

  test("a block asked for twice, the first cut off once the follower was off the list, still tells them", async () => {
    const { graph, ports, list, spaces } = world();
    await graph.ask(B, A, "follow");
    const notices = ports as { untell: NonNullable<GraphPorts["untell"]> };
    const { untell } = notices;
    notices.untell = () => Promise.reject(new Error("cut off"));
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const { remove } = members;
    members.remove = async (did, type, dids) =>
      type === "sh.unset.space.friends" ? { ok: false, failure: "pds_unreachable" } : remove(did, type, dids);
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect([...list(A, "sh.unset.space.followers")]).toEqual([]);
    const told = () => [...spaces.keys()].filter((key) => key.startsWith(`${inboxOf(B)} ${A} sh.unset.graph.notice`));
    expect(told()).toEqual([]);
    members.remove = remove;
    notices.untell = untell;
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: false } });
    expect(told()).toHaveLength(1);
  });

  test("a block asked for again right after the follower was seen on the list still tells them", async () => {
    const { graph, ports, list, spaces } = world();
    await graph.ask(B, A, "follow");
    let again = false;
    const first = createGraph({
      ...ports,
      isElsewhere: () => Promise.resolve(true),
      members: {
        ...ports.members,
        list: async (did, type) => {
          const read = await ports.members.list(did, type);
          if (!again && did === A && type === "sh.unset.space.followers") {
            again = true;
            await ports.ended.begin({ actor: A, other: B, askedAt: ports.now(), actions: ["block"] });
          }
          return read;
        },
      },
    });
    await first.block(A, B);
    expect(again).toBe(true);
    // The first one takes them off all the same.
    expect([...list(A, "sh.unset.space.followers")]).toEqual([]);
    expect((await graph.reconcile(A)).ok).toBe(true);
    const told = [...spaces.keys()].filter((key) => key.startsWith(`${inboxOf(B)} ${A} sh.unset.graph.notice`));
    expect(told).toHaveLength(1);
    expect(await ports.ended.between(A, B)).toEqual([]);
  });

  test("a block that could neither take the member off the other's followers nor tell them is finished by a retry", async () => {
    const { graph, ports, list } = world();
    await graph.ask(A, B, "follow");
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const foreign = ports.foreign as { put: GraphPorts["foreign"]["put"] };
    const { remove } = members;
    const { put } = foreign;
    members.remove = async (did, ...rest) =>
      did === B ? { ok: false, failure: "pds_unreachable" } : remove(did, ...rest);
    foreign.put = async () => ({ ok: false, failure: "pds_unreachable" });
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect(await graph.safety(A, B)).toEqual({ ok: true, value: { blocked: true, muted: false } });
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    members.remove = remove;
    foreign.put = put;
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: false } });
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "none" });
  });

  test("a block that could not take what they did out of the notifications does the rest, and a retry finishes it", async () => {
    const { graph, ports, told, list } = world();
    await graph.ask(B, A, "follow");
    await graph.ask(B, A, "friend");
    const notices = ports as { untell: NonNullable<GraphPorts["untell"]> };
    const { untell } = notices;
    notices.untell = () => Promise.reject(new Error("down"));
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect(await graph.safety(A, B)).toEqual({ ok: true, value: { blocked: true, muted: false } });
    expect([...list(A, "sh.unset.space.followers")]).toEqual([]);
    notices.untell = untell;
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: false } });
    expect(told).toEqual([]);
  });

  test("a request announced while a block can no longer be read is taken back", async () => {
    const { graph, ports, told, gone } = world();
    const notices = ports as { tell: GraphPorts["tell"] };
    const { tell } = notices;
    notices.tell = async (...args) => {
      await tell(...args);
      gone.add(A);
    };
    expect(await graph.ask(B, A, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    expect(told).toEqual([]);
    gone.delete(A);
    const inbox = await graph.inbox(A);
    expect(inbox.ok && inbox.value.requests.map((request) => request.did)).toEqual([B]);
  });

  test("blocking someone tells them nothing, whether or not they followed", async () => {
    const { graph, told } = world();
    await graph.block(A, B);
    expect(told).toEqual([]);
    const follower = world();
    await follower.graph.ask(B, A, "follow");
    await follower.graph.block(A, B);
    expect(follower.told.filter((line) => line.endsWith(`-> ${B}`))).toEqual([]);
  });

  test("a block is kept on the chat side and an unblock clears it; one chat did not keep is done all the same, and repeated", async () => {
    const { graph, chat } = world();
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: false } });
    expect(await graph.unblock(A, B)).toEqual({ ok: true, value: undefined });
    expect(chat).toEqual([`${A} ignores ${B}`, `${A} unignores ${B}`]);
    // Chat down: everything but the chat side is still done.
    const down = world(false);
    await down.graph.ask(A, B, "friend");
    await down.graph.answer(B, A, true);
    await down.graph.inbox(A);
    expect(await down.graph.block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect(await down.graph.safety(A, B)).toEqual({ ok: true, value: { blocked: true, muted: false } });
    expect([...down.list(A, "barred")]).toEqual([B]);
    expect([...down.list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(await down.graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect(await down.graph.unblock(A, B)).toEqual({ ok: false, failure: "failed" });
  });

  test("the member's next visit repeats what chat did not take of a block, and only that", async () => {
    const { graph, ports, chat, spaces } = world();
    const side = ports as { chat: NonNullable<GraphPorts["chat"]> };
    const { chat: keep } = side;
    side.chat = () => Promise.resolve(false);
    await graph.ask(B, A, "follow");
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect((await graph.reconcile(A)).ok).toBe(false);
    const left = spaces.size;
    side.chat = keep;
    const store = ports.own as { put: GraphPorts["own"]["put"] };
    const { put } = store;
    const written: string[] = [];
    store.put = (did, collection, ...rest) => {
      written.push(collection);
      return put(did, collection, ...rest);
    };
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect(written).toEqual([]);
    expect(chat).toEqual([`${A} ignores ${B}`]);
    await graph.reconcile(A);
    expect(chat).toHaveLength(1);
    expect(spaces.size).toBe(left);
  });

  test("a block that chat never took is lifted without asking chat for it again", async () => {
    const { graph, ports, chat } = world();
    const side = ports as { chat: NonNullable<GraphPorts["chat"]> };
    const { chat: keep } = side;
    side.chat = () => Promise.resolve(false);
    await graph.block(A, B);
    side.chat = keep;
    expect(await graph.unblock(A, B)).toEqual({ ok: true, value: undefined });
    expect(chat).toEqual([`${A} unignores ${B}`]);
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect(chat).toHaveLength(1);
    expect(await graph.safety(A, B)).toEqual({ ok: true, value: { blocked: false, muted: false } });
  });

  test("a block that got no turn is done, and its visit finishes all of it, chat included", async () => {
    const { ports, list, chat } = world();
    let turns = 0;
    const busy = Object.assign(new Error("lock.timeout"), { code: "lock.timeout" });
    for (const after of [0, 1]) {
      turns = 0;
      const graph = createGraph({
        ...ports,
        serialize: (_did, work) => ((turns += 1) > after ? Promise.reject(busy) : work()),
      });
      const blocked = await graph.block(A, B);
      // With the other person's server apart (./graph-elsewhere.test.ts), telling them takes another turn.
      expect(blocked).toEqual({ ok: true, value: { waiting: after === 0 || ports.isElsewhere !== undefined } });
      const visit = createGraph(ports);
      expect((await visit.reconcile(A)).ok).toBe(true);
      expect([...list(A, "barred")]).toEqual([B]);
      expect(new Set(chat)).toEqual(new Set([`${A} ignores ${B}`]));
      chat.length = 0;
    }
  });

  test("a block holds in chat too while the member's own server is away", async () => {
    const { graph, ports, chat } = world();
    ports.own.put = () => Promise.resolve({ ok: false, failure: "pds_unreachable" });
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect(chat).toEqual([`${A} ignores ${B}`]);
    expect(await graph.safety(A, B)).toEqual({ ok: true, value: { blocked: true, muted: false } });
    expect(await graph.choose(A, B, true)).toEqual({ ok: false, failure: "blocked" });
    expect(await graph.ask(A, B, "friend")).toEqual({ ok: false, failure: "blocked" });
  });

  test("a follow made while a block of them is unfinished looks made, also when the clock that wrote the block is ahead", async () => {
    const { graph, ports } = world();
    const put = ports.own.put.bind(ports.own);
    ports.own.put = (did, ...record) =>
      did === B ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : put(did, ...record);
    const ahead = createGraph({ ...ports, now: () => "2026-12-03T00:00:00.000Z" });
    expect(await ahead.block(B, A)).toEqual({ ok: true, value: { waiting: true } });
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "accepted" });
  });

  test("a follow of someone who blocked the member ends, though they take no notice from them", async () => {
    const { graph, ports, own } = world();
    await graph.block(B, A);
    await graph.ask(A, B, "follow");
    ports.foreign.put = () => Promise.resolve({ ok: false, failure: "failed" });
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: false } });
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
  });

  test("a muted account's requests are not listed, yet its follow is taken", async () => {
    const { graph, list } = world();
    await graph.mute(A, B, true);
    await graph.ask(B, A, "friend");
    await graph.ask(B, A, "follow");
    const inbox = await graph.inbox(A);
    expect(inbox.ok && inbox.value).toEqual({ requests: [], notices: [] });
    expect([...list(A, "sh.unset.space.followers")]).toEqual([B]);
    await graph.mute(A, B, false);
    const again = await graph.inbox(A);
    expect(again.ok && again.value.requests.map((r) => r.kind)).toEqual(["friend"]);
  });

  test("inbox records that break their lexicon are read as absent, and never copied into the member's side", async () => {
    const { graph, own, spaces } = world();
    await graph.ask(A, B, "friend");
    const { key: asked } = requestLeft(spaces, A, B);
    spaces.set(asked, { ...object(spaces.get(asked)), createdAt: "not a date" });
    const inbox = await graph.inbox(B);
    expect(inbox.ok && inbox.value.requests).toEqual([]);
    spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice bad`, {
      $type: "sh.unset.graph.notice",
      subject: A,
      kind: "friend-accepted",
      createdAt: "not a date",
      requestId: friendOf(own, A, B).requestId,
    });
    await graph.sync(A, B);
    expect(friendOf(own, A, B).state).toBe("pending");
  });

  test("the friendRequests preference refuses senders up front and hides their requests in the inbox", async () => {
    const { graph, own, spaces, gone } = world();
    const prefer = (friendRequests: string) =>
      own.set(`${A} sh.unset.preferences self`, { privacy: { friendRequests } });
    prefer("nobody");
    expect(await graph.ask(B, A, "friend")).toEqual({ ok: false, failure: "requests_closed" });
    prefer("followers");
    expect(await graph.ask(B, A, "friend")).toEqual({ ok: false, failure: "requests_closed" });
    await graph.ask(B, A, "follow");
    expect(await graph.ask(B, A, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    // A request written while A's grant was unreadable, or by another app, is hidden by A's own inbox.
    gone.add(A);
    expect(await graph.ask(C, A, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    gone.delete(A);
    requestLeft(spaces, C, A);
    const inbox = await graph.inbox(A);
    expect(inbox.ok && inbox.value.requests.map((r) => r.did)).toEqual([B]);
    prefer("anyone");
    const open = await graph.inbox(A);
    expect(open.ok && open.value.requests.map((r) => r.did).sort()).toEqual([B, C]);
  });

  test("public copies follow the preferences: published when on, kept current, cleared when off", async () => {
    const { graph, own, repo } = world();
    const prefer = (on: boolean) =>
      own.set(`${A} sh.unset.preferences self`, { privacy: { publicFollows: on, publicFriends: on } });
    await graph.ask(A, B, "follow");
    expect(repo.size).toBe(0);
    prefer(true);
    await graph.publish(A);
    expect([...repo.keys()]).toEqual([`${A} sh.unset.graph.follow ${B}`]);
    expect(repo.get(`${A} sh.unset.graph.follow ${B}`)).toMatchObject({ $type: "sh.unset.graph.follow", subject: B });
    await graph.ask(A, C, "friend");
    await graph.answer(C, A, true);
    await graph.inbox(A);
    expect(repo.get(`${A} sh.unset.graph.friend ${C}`)).toMatchObject({ subject: C, state: "accepted" });
    await graph.end(A, B, "follow");
    expect(repo.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
    prefer(false);
    await graph.publish(A);
    expect(repo.size).toBe(0);
  });

  test("lists turned off are cleared also while what the member ended cannot be read, and that stops one still on", async () => {
    const { graph, own, repo, ports } = world();
    const prefer = (publicFollows: boolean, publicFriends: boolean) =>
      own.set(`${A} sh.unset.preferences self`, { privacy: { publicFollows, publicFriends } });
    await graph.ask(A, B, "follow");
    prefer(true, false);
    await graph.publish(A);
    expect(repo.size).toBe(1);
    Object.assign(ports.ended, { of: () => Promise.reject(new Error("the database is away")) });
    for (const [follows, friends] of [
      [true, false],
      [false, true],
    ] as const) {
      prefer(follows, friends);
      expect(await graph.publish(A)).toMatchObject({ ok: false });
    }
    prefer(false, false);
    expect(await graph.publish(A)).toEqual({ ok: true, value: undefined });
    expect(repo.size).toBe(0);
  });

  test("a public list whose clear failed is cleared on the next reconcile", async () => {
    const { graph, own, repo, ports } = world();
    const prefer = (on: boolean) =>
      own.set(`${A} sh.unset.preferences self`, { privacy: { publicFollows: on, publicFriends: on } });
    await graph.ask(A, B, "follow");
    prefer(true);
    await graph.publish(A);
    expect(repo.size).toBe(1);
    const published = ports.published as { remove: NonNullable<typeof ports.published>["remove"] };
    const remove = published.remove;
    published.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    prefer(false);
    expect(await graph.publish(A)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(await graph.reconcile(A)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(repo.size).toBe(1);
    published.remove = remove;
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect(repo.size).toBe(0);
  });

  test("reconcile names what it saw, the same while nothing moves and different once a request arrives", async () => {
    const { graph } = world();
    const first = await graph.reconcile(A);
    expect(first.ok && typeof first.value === "string").toBe(true);
    expect(await graph.reconcile(A)).toEqual(first);
    await graph.ask(B, A, "friend");
    const asked = await graph.reconcile(A);
    expect(asked.ok && typeof asked.value === "string" && asked.value !== (first.ok ? first.value : "")).toBe(true);
  });

  test("a follow that ended is in no public copy, also while its own record cannot be taken away", async () => {
    const { graph, own, repo, ports } = world();
    own.set(`${A} sh.unset.preferences self`, { privacy: { publicFollows: true } });
    await graph.ask(A, B, "follow");
    expect(repo.has(`${A} sh.unset.graph.follow ${B}`)).toBe(true);
    const remove = ports.own.remove.bind(ports.own);
    ports.own.remove = () => Promise.resolve({ ok: false, failure: "pds_unreachable" });
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: true } });
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(true);
    await graph.publish(A);
    expect(repo.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
    ports.own.remove = remove;
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
  });

  test("whoever was taken off the followers may not ask to be friends as one, although still listed", async () => {
    const { graph, own, ports } = world();
    own.set(`${B} sh.unset.preferences self`, { privacy: { friendRequests: "followers" } });
    await graph.ask(A, B, "follow");
    ports.members.remove = () => Promise.resolve({ ok: false, failure: "pds_unreachable" });
    expect(await graph.removeFollower(B, A)).toEqual({ ok: true, value: { waiting: true } });
    expect(await graph.ask(A, B, "friend")).toEqual({ ok: false, failure: "requests_closed" });
  });

  test("a block whose list removal failed is finished by the next reconcile, which then settles", async () => {
    const { graph, list, ports } = world();
    await graph.ask(B, A, "follow");
    await graph.choose(A, B, true);
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const remove = members.remove;
    members.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    expect(await graph.block(A, B)).toEqual({ ok: true, value: { waiting: true } });
    expect([...list(A, "sh.unset.space.followers")]).toEqual([B]);
    expect(await graph.reconcile(A)).toEqual({ ok: false, failure: "pds_unreachable" });
    members.remove = remove;
    list(A, "barred").clear();
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect([...list(A, "sh.unset.space.followers")]).toEqual([]);
    expect([...list(A, "sh.unset.space.chosen")]).toEqual([]);
    expect([...list(A, "barred")]).toEqual([B]);
    const settled = await graph.reconcile(A);
    expect(settled.ok && typeof settled.value === "string").toBe(true);
    expect(await graph.reconcile(A)).toEqual(settled);
  });

  test("an unfollow whose list removal met an ended grant is finished by the followed member's reconcile", async () => {
    const { graph, list, gone } = world();
    await graph.ask(A, B, "follow");
    gone.add(B);
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: false } });
    gone.delete(B);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
  });

  test("a follow-ended notice whose follower cannot be read for now is applied by a later reconcile", async () => {
    const { graph, list, gone, ports } = world();
    await graph.ask(A, B, "follow");
    gone.add(B);
    await graph.end(A, B, "follow");
    gone.delete(B);
    const own = ports.own as { get: GraphPorts["own"]["get"] };
    const get = own.get;
    own.get = (did, collection, rkey) =>
      did === A ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : get(did, collection, rkey);
    expectAskedAgain(await graph.reconcile(B));
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    own.get = get;
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
  });

  test("a follow-ended notice from a follower whose grant is gone changes nothing and never stops reconcile", async () => {
    const { graph, list, gone, ports } = world();
    await graph.ask(A, B, "follow");
    gone.add(B);
    await graph.end(A, B, "follow");
    gone.delete(B);
    gone.add(A);
    // The notice alone, as another app leaves it: only what the follower ended through unset is known to be over.
    for (const each of (await ports.ended.of(A)).filter(isEnded)) await ports.ended.clear(each);
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
  });

  test("an unfollow through unset takes the member off the other's list though their own grant is gone by then", async () => {
    const { graph, list, gone, ports } = world();
    await graph.ask(A, B, "follow");
    gone.add(B);
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: { waiting: false } });
    gone.delete(B);
    gone.add(A);
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(await ports.ended.of(A)).toEqual([]);
  });

  test("a follower who cannot be read for now holds up neither a later writer's notice nor the list repairs", async () => {
    const { graph, list, gone, ports } = world();
    const X = "did:plc:xxxxxxxxxxxxxxxxxxxxxxxx" as Did;
    await graph.ask(A, B, "follow");
    await graph.ask(C, B, "follow");
    gone.add(B);
    await graph.end(A, B, "follow");
    await graph.end(C, B, "follow");
    gone.delete(B);
    list(B, "sh.unset.space.chosen").add(X);
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const remove = members.remove;
    members.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    await graph.block(B, X);
    members.remove = remove;
    list(B, "barred").clear();
    const own = ports.own as { get: GraphPorts["own"]["get"] };
    const get = own.get;
    own.get = (did, collection, rkey) =>
      did === A ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : get(did, collection, rkey);
    expectAskedAgain(await graph.reconcile(B));
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    expect([...list(B, "sh.unset.space.chosen")]).toEqual([]);
    expect([...list(B, "barred")]).toEqual([X]);
    own.get = get;
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
  });

  test("an unblock whose opening of the inbox was sent twice leaves a visit due, as the first may still land", async () => {
    for (const repeated of [false, true]) {
      const { graph, ports, ahead } = world();
      await graph.block(A, B);
      const remove = ports.members.remove.bind(ports.members);
      const lists = ports.members as { remove: typeof remove };
      lists.remove = async (...asked) => {
        const done = await remove(...asked);
        return done.ok ? { ok: true, value: { repeated } } : done;
      };
      expect(await graph.unblock(A, B)).toMatchObject({ ok: true });
      expect(ahead.has(A)).toBe(repeated);
    }
  });

  test("a block whose inbox bar failed during repair is still taken off the lists, and barred by the next reconcile", async () => {
    const { graph, list, own, ports } = world();
    await graph.ask(B, A, "follow");
    const members = ports.members as { bar: GraphPorts["members"]["bar"] };
    const { bar } = members;
    // As another app leaves it: the record alone.
    own.set(`${A} sh.unset.graph.block ${B}`, { $type: "sh.unset.graph.block", subject: B });
    members.bar = async () => ({ ok: false, failure: "pds_unreachable" });
    expect(await graph.reconcile(A)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect([...list(A, "sh.unset.space.followers")]).toEqual([]);
    expect([...list(A, "barred")]).toEqual([]);
    members.bar = bar;
    expect(await graph.reconcile(A)).toEqual({ ok: true, value: null });
    expect([...list(A, "barred")]).toEqual([B]);
  });

  /** B's visit that takes A off for an ended follow, and `meanwhile` before A's server stops answering. */
  async function takenOffThenAway(meanwhile: (w: World) => Promise<unknown>, elsewhere = false) {
    const w = world();
    const { graph, own, gone, spaces, ports } = w;
    await graph.ask(A, B, "follow");
    if (elsewhere) {
      // Another app ended it, so nothing here says so but the notice.
      own.delete(`${A} sh.unset.graph.follow ${B}`);
      spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice n`, {
        $type: "sh.unset.graph.notice",
        subject: B,
        kind: "follow-ended",
        createdAt: ports.now(),
      });
    } else {
      gone.add(B);
      await graph.end(A, B, "follow");
      gone.delete(B);
    }
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const store = ports.own as { get: GraphPorts["own"]["get"] };
    const { remove } = members;
    const { get } = store;
    members.remove = async (did, type, dids) => {
      members.remove = remove;
      await meanwhile(w);
      store.get = (d, collection, rkey) =>
        d === A ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : get(d, collection, rkey);
      return remove(did, type, dids);
    };
    expectAskedAgain(await graph.reconcile(B));
    // Nobody knows of a newer follow, so they stay off, however often it is tried.
    expect([...w.list(B, "sh.unset.space.followers")]).toEqual([]);
    expectAskedAgain(await graph.reconcile(B));
    expect([...w.list(B, "sh.unset.space.followers")]).toEqual([]);
    return { ...w, back: () => void (store.get = get) };
  }
  const followAgain = async ({ graph }: World) =>
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });

  test.each([
    ["here", false],
    ["with another app", true],
  ])(
    "someone taken off for a follow they ended %s stays off until a newer one is seen, and is listed again then",
    async (_where, elsewhere) => {
      const { graph, list, back, pending } = await takenOffThenAway(followAgain, elsewhere);
      expect(pending).toContain(B);
      back();
      expect((await graph.reconcile(B)).ok).toBe(true);
      expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
      // That is over with it: a visit finds nothing more to do.
      const next = await graph.reconcile(B);
      expect(next.ok && typeof next.value).toBe("string");
    },
  );

  test.each([
    ["here", false],
    ["with another app", true],
  ])("someone who only ended their follow %s is off for good once their server is back", async (_where, elsewhere) => {
    const { graph, list, back } = await takenOffThenAway(() => Promise.resolve(), elsewhere);
    back();
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "none" });
  });

  test.each<[string, (graph: Graph) => Promise<unknown>]>([
    ["took them off", (graph) => graph.removeFollower(B, A)],
    [
      "blocked them for a while",
      async (graph) => {
        await graph.block(B, A);
        await graph.unblock(B, A);
      },
    ],
  ])("a newer follow lists nobody again once the member %s while their server was away", async (_how, end) => {
    const { graph, list, back } = await takenOffThenAway(followAgain);
    await end(graph);
    back();
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
  });

  describe.each<[string, Record<string, string>]>([
    ["is still pending", { state: "pending", createdAt: "2026-12-03T00:00:00.000Z" }],
    ["has no date that can be read", { state: "accepted", createdAt: "soon" }],
    ["has no date", { state: "accepted" }],
  ])("a newer follow that %s", (_what, said) => {
    const written = async ({ own }: Pick<World, "own">) =>
      void own.set(`${A} sh.unset.graph.follow ${B}`, { $type: "sh.unset.graph.follow", subject: B, ...said });

    test.each([
      ["here", false],
      ["with another app", true],
    ])("lists nobody whose earlier one ended %s while their server was away", async (_where, elsewhere) => {
      const { graph, list, back } = await takenOffThenAway(written, elsewhere);
      back();
      expect((await graph.reconcile(B)).ok).toBe(true);
      expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    });

    test.each(["before", "while"])("lists nobody when it is there %s an ended one is taken off", async (when) => {
      const w = world();
      const { graph, list, gone, ports } = w;
      await graph.ask(A, B, "follow");
      gone.add(B);
      await graph.end(A, B, "follow");
      gone.delete(B);
      const members = ports.members as { remove: GraphPorts["members"]["remove"] };
      const { remove } = members;
      if (when === "before") await written(w);
      members.remove = async (...asked) => {
        members.remove = remove;
        await written(w);
        return remove(...asked);
      };
      expect((await graph.reconcile(B)).ok).toBe(true);
      expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    });

    test("lists nobody when the member had taken them off", async () => {
      const w = world();
      const { graph, list, ports } = w;
      await graph.ask(A, B, "follow");
      const members = ports.members as { remove: GraphPorts["members"]["remove"] };
      const { remove } = members;
      members.remove = async (...asked) => {
        members.remove = remove;
        // Followed again here, which ends the removal, and then another app wrote over that.
        expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
        await written(w);
        return remove(...asked);
      };
      await graph.removeFollower(B, A);
      await graph.reconcile(B);
      expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
    });
  });

  test("a follow made again while its old follow-ended notice is applied stays listed", async () => {
    const { graph, list, gone, ports } = world();
    await graph.ask(A, B, "follow");
    gone.add(B);
    await graph.end(A, B, "follow");
    gone.delete(B);
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const remove = members.remove;
    members.remove = async (did, type, dids) => {
      members.remove = remove;
      expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
      return remove(did, type, dids);
    };
    expect((await graph.reconcile(B)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "accepted" });
  });

  /** Leaves B `count` notices from `from` that they follow B no more. */
  const leaveEndings = ({ spaces }: World, from: Did, count: number) => {
    for (let n = 0; n < count; n++)
      spaces.set(`${inboxOf(B)} ${from} sh.unset.graph.notice n${n}`, {
        $type: "sh.unset.graph.notice",
        subject: B,
        kind: "follow-ended",
        createdAt: `2026-12-01T00:00:0${n}Z`,
      });
  };
  /** Has `answer` answer each read of the records of `did`, and counts them. */
  const readsOf = ({ ports }: World, did: Did, answer: GraphPorts["own"]["get"]) => {
    const own = ports.own as { get: GraphPorts["own"]["get"] };
    const { get } = own;
    const reads = { count: 0 };
    own.get = (who, collection, rkey) => {
      if (who !== did) return get(who, collection, rkey);
      reads.count += 1;
      return answer(who, collection, rkey);
    };
    return reads;
  };

  test("a follow-ended notice from someone who never followed asks nothing of their server", async () => {
    const w = world();
    leaveEndings(w, C, 5);
    const reads = readsOf(w, C, () => Promise.resolve({ ok: false, failure: "pds_unreachable" }));
    expect(await w.graph.inbox(B)).toEqual({ ok: true, value: { requests: [], notices: [] } });
    // Nor does their server being away have the member's next visit wait.
    expect((await w.graph.reconcile(B)).ok).toBe(true);
    expect(reads.count).toBe(0);
  });

  test("a follower's slow server is asked no more once the time of one inbox read is up", async () => {
    const w = world();
    await w.graph.ask(A, B, "follow");
    leaveEndings(w, A, 5);
    const reads = readsOf(w, A, () => {
      setSystemTime(Date.now() + 5_000);
      return Promise.resolve({
        ok: true,
        value: { value: { subject: B, state: "accepted", createdAt: "2027-01-01T00:00:00Z" } },
      });
    });
    try {
      expect((await w.graph.inbox(B)).ok).toBe(true);
    } finally {
      setSystemTime();
    }
    expect(reads.count).toBe(2);
    expect([...w.list(B, "sh.unset.space.followers")]).toEqual([A]);
  });

  test("a follower's server that never answers holds an inbox read up for its time and no longer", async () => {
    const w = world();
    await w.graph.ask(A, B, "follow");
    leaveEndings(w, A, 5);
    readsOf(w, A, () => new Promise(() => undefined));
    jest.useFakeTimers();
    try {
      let answered: unknown = "waiting";
      void w.graph.inbox(B).then((load) => (answered = load));
      for (let turn = 0; turn < 200; turn++) await Promise.resolve();
      expect(answered).toBe("waiting");
      jest.advanceTimersByTime(8_000);
      for (let turn = 0; turn < 200; turn++) await Promise.resolve();
      expect(answered).toEqual({ ok: true, value: { requests: [], notices: [] } });
    } finally {
      jest.useRealTimers();
    }
    expect([...w.list(B, "sh.unset.space.followers")]).toEqual([A]);
  });

  test("an old follow-ended notice never lists a follower who was already taken off, even when a read fails", async () => {
    const { graph, list, gone, ports } = world();
    await graph.ask(A, B, "follow");
    // B's side is left to finish, though another app took A off the list already.
    gone.add(B);
    await graph.end(A, B, "follow");
    gone.delete(B);
    list(B, "sh.unset.space.followers").delete(A);
    const own = ports.own as { get: GraphPorts["own"]["get"] };
    const get = own.get;
    let reads = 0;
    own.get = (did, collection, rkey) =>
      did === A && (reads += 1) > 1
        ? Promise.resolve({ ok: false, failure: "pds_unreachable" })
        : get(did, collection, rkey);
    expectAskedAgain(await graph.reconcile(B));
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
  });

  test("a follow-ended notice still removes a follower the list read did not return", async () => {
    const { graph, list, gone, ports } = world();
    await graph.ask(A, B, "follow");
    gone.add(B);
    await graph.end(A, B, "follow");
    gone.delete(B);
    const members = ports.members as { list: GraphPorts["members"]["list"] };
    const all = members.list;
    members.list = async (did, type) => {
      const listed = await all(did, type);
      return listed.ok ? { ok: true, value: listed.value.filter((d) => d !== A) } : listed;
    };
    expect((await graph.reconcile(B)).ok).toBe(true);
    members.list = all;
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
  });

  test("following again lists a follower whose first follow was kept but never listed", async () => {
    const { graph, list, own, ports } = world();
    const members = ports.members as { add: GraphPorts["members"]["add"] };
    const store = ports.own as { remove: GraphPorts["own"]["remove"] };
    const { add } = members;
    const { remove } = store;
    members.add = async () => ({ ok: false, failure: "pds_unreachable" });
    store.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    expect((await graph.ask(A, B, "follow")).ok).toBe(false);
    members.add = add;
    store.remove = remove;
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(true);
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
  });

  test("a follow whose listing failed leaves no follow behind", async () => {
    const { graph, own, gone } = world();
    gone.add(B);
    expect((await graph.ask(A, B, "follow")).ok).toBe(false);
    gone.delete(B);
    expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
  });

  test("no one blocks or mutes themself", async () => {
    const { graph } = world();
    expect(await graph.block(A, A)).toEqual({ ok: false, failure: "self" });
    expect(await graph.mute(A, A, true)).toEqual({ ok: false, failure: "self" });
  });
});

describe("telling the other member", () => {
  test("a friend request and its approval each leave a pointer in the other's notifications", async () => {
    const { graph, told } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.inbox(A);
    expect(told).toEqual([`friend_accepted ${B} -> ${A}`]);
  });

  test("an answered friend request takes its pointer back, approved or declined", async () => {
    const { graph, told } = world();
    await graph.ask(A, B, "friend");
    await graph.ask(C, B, "friend");
    expect(told).toEqual([`friend_request ${A} -> ${B}`, `friend_request ${C} -> ${B}`]);
    await graph.answer(B, C, false);
    expect(told).toEqual([`friend_request ${A} -> ${B}`]);
    await graph.answer(B, A, true);
    expect(told.filter((line) => line.startsWith("friend_request"))).toEqual([]);
  });

  test.each(["answered", "withdrawn"] as const)(
    "a request that is %s is taken back by the name it was told by",
    async (how) => {
      const { graph, ports } = world();
      const names: (string | undefined)[] = [];
      const notices = ports as { tell: typeof ports.tell; untell: NonNullable<typeof ports.untell> };
      notices.tell = async (_to, reason, _about, event) => void (reason === "friend_request" && names.push(event));
      notices.untell = async (_to, _reason, _about, what) => void names.push(what === "all" ? what : what.event);
      await graph.ask(A, B, "friend");
      await (how === "answered" ? graph.answer(B, A, true) : graph.end(A, B, "friend"));
      expect(names[0]).toContain("#");
      expect(names).toEqual([names[0], names[0]]);
    },
  );

  test("a withdrawn friend request takes its pointer back; an ended friendship keeps the old ones", async () => {
    const { graph, told } = world();
    await graph.ask(A, B, "friend");
    await graph.end(A, B, "friend");
    expect(told).toEqual([]);
    await graph.ask(C, B, "friend");
    await graph.answer(B, C, true);
    await graph.inbox(C);
    await graph.end(C, B, "friend");
    expect(told).toEqual([`friend_accepted ${B} -> ${C}`]);
  });

  test("an unfriend, an unfollow or a removed follower is never announced", async () => {
    const friends = world();
    await friends.graph.ask(A, B, "friend");
    await friends.graph.answer(B, A, true);
    await friends.graph.inbox(A);
    await friends.graph.end(A, B, "friend");
    await friends.graph.inbox(B);
    expect(friends.told.filter((line) => line.startsWith("friend_ended"))).toEqual([]);
    expect(await friends.graph.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
    const follows = world();
    await follows.graph.ask(A, B, "follow");
    await follows.graph.end(A, B, "follow");
    await follows.graph.ask(C, A, "follow");
    await follows.graph.removeFollower(A, C);
    expect(follows.told).toEqual([`new_follower ${A} -> ${B}`, `new_follower ${C} -> ${A}`]);
  });

  test("a follow is answered without waiting for the notification, and one that fails changes nothing", async () => {
    const { graph, ports } = world();
    const tells = [() => new Promise<void>(() => undefined), () => Promise.reject(new Error("down"))];
    Object.assign(ports, { tell: () => tells.shift()?.() });
    expect(await graph.ask(A, B, "follow")).toMatchObject({ ok: true });
    expect(await graph.ask(C, B, "follow")).toMatchObject({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  test("a follow whose notice was cut off is told of at the next visit to the member followed, and only then", async () => {
    const { graph, ports, told } = world();
    const { tell } = ports;
    Object.assign(ports, { tell: () => new Promise<void>(() => undefined) });
    await graph.ask(A, B, "follow");
    await graph.ask(C, B, "follow");
    await graph.end(C, B, "follow");
    Object.assign(ports, { tell });
    await graph.reconcile(B);
    expect(told).toEqual([`new_follower ${A} -> ${B}`]);
    await graph.reconcile(B);
    expect(told).toHaveLength(1);
  });

  /** Lets what a follow leaves to run after its answer run. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  const unreadable = (w: World, did: Did, collection: string, failure: "pds_unreachable" | "session_ended") => {
    const own = w.ports.own as { get: GraphPorts["own"]["get"] };
    const { get } = own;
    own.get = (who, where, rkey) =>
      who === did && where === collection ? Promise.resolve({ ok: false, failure }) : get(who, where, rkey);
    return () => void (own.get = get);
  };

  test.each<[string, (w: World) => () => void]>([
    [
      "could not be stored",
      ({ ports }) => {
        const { tell } = ports;
        Object.assign(ports, { tell: () => Promise.reject(new Error("down")) });
        return () => void Object.assign(ports, { tell });
      },
    ],
    ["met mutes nobody could read", (w) => unreadable(w, B, "sh.unset.graph.mute", "pds_unreachable")],
    [
      "met an account whose state nobody could read",
      ({ ports, own }) => {
        const { active } = ports;
        // While the follow is made it still answers.
        const made = () => own.has(`${A} sh.unset.graph.follow ${B}`);
        Object.assign(ports, {
          active: (did: Did) => (did === A && made() ? Promise.reject(new Error("down")) : active(did)),
        });
        return () => void Object.assign(ports, { active });
      },
    ],
  ])("a follow whose notice %s is told of once that is over, and once only", async (_what, down) => {
    const w = world();
    const { graph, ports, told } = w;
    const up = down(w);
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
    await settled();
    expect(await ports.ended.admissions(B)).toHaveLength(1);
    // A visit meanwhile comes to nothing either, fails nothing, and says when to look again.
    const visited = await graph.reconcile(B);
    expect(visited.ok && (visited.againMs ?? 0) > 0).toBe(true);
    expect(await ports.ended.admissions(B)).toHaveLength(1);
    up();
    expect(told).toEqual([]);
    await graph.reconcile(B);
    expect(told).toEqual([`new_follower ${A} -> ${B}`]);
    expect(await ports.ended.admissions(B)).toEqual([]);
    await graph.reconcile(B);
    expect(told).toHaveLength(1);
  });

  test("a follow whose mutes could not be read again after it was told of is asked about later, and stays told", async () => {
    const w = world();
    const { graph, ports, told } = w;
    const { tell } = ports;
    let up = () => {};
    Object.assign(ports, {
      tell: async (...what: Parameters<GraphPorts["tell"]>) => {
        await tell(...what);
        up = unreadable(w, B, "sh.unset.graph.mute", "pds_unreachable");
      },
    });
    await graph.ask(A, B, "follow");
    await settled();
    expect(told).toEqual([`new_follower ${A} -> ${B}`]);
    expect(await ports.ended.admissions(B)).toHaveLength(1);
    up();
    // Muted by then: what was told unread goes too.
    await graph.mute(B, A, true);
    await graph.reconcile(B);
    expect(told).toEqual([]);
    expect(await ports.ended.admissions(B)).toEqual([]);
  });

  test("a follow of someone who muted the follower is over with its notice kept back", async () => {
    const { graph, ports, told } = world();
    await graph.mute(B, A, true);
    await graph.ask(A, B, "follow");
    await settled();
    expect(told).toEqual([]);
    expect(await ports.ended.admissions(B)).toEqual([]);
  });

  test("a notice that cannot be sent for a week is given up", async () => {
    const w = world();
    const { ports } = w;
    unreadable(w, A, "sh.unset.graph.block", "session_ended");
    const made = "2026-12-02T00:00:30.000Z";
    const left = async (at: string) => {
      expect((await createGraph({ ...ports, now: () => at }).reconcile(B)).ok).toBe(true);
      return (await ports.ended.admissions(B)).length;
    };
    w.own.set(`${A} sh.unset.graph.follow ${B}`, {
      $type: "sh.unset.graph.follow",
      subject: B,
      state: "accepted",
      createdAt: made,
    });
    const since = await ports.ended.versions(A, B);
    await ports.ended.admitting({ owner: B, person: A, list: "sh.unset.space.followers", since, made });
    expect(await left("2026-12-08T00:00:00.000Z")).toBe(1);
    expect(await left("2026-12-10T00:00:00.000Z")).toBe(0);
  });

  test("a follow that was told of leaves nothing for a visit", async () => {
    const { graph, ports, told } = world();
    await graph.ask(A, B, "follow");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await ports.ended.admissions(B)).toEqual([]);
    await graph.reconcile(B);
    expect(told).toEqual([`new_follower ${A} -> ${B}`]);
  });

  test("a request from someone the member blocked or muted is never announced", async () => {
    const { graph, told } = world();
    await graph.block(B, A);
    await graph.ask(A, B, "follow");
    await graph.mute(B, C, true);
    await graph.ask(C, B, "friend");
    expect(told.filter((line) => line.endsWith(`-> ${B}`))).toEqual([]);
  });

  test("a member's friendship shows accepted from the other's notice alone, without reading the whole inbox", async () => {
    const { graph } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.sync(A, B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
  });
});

describe("portable friendship lifecycle", () => {
  test("a compatible account outside Unset can receive a request", async () => {
    const { graph, localMembers, spaces } = world();
    localMembers.delete(B);
    expect(await graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    requestLeft(spaces, A, B);
  });

  test("unsupported inboxes and unavailable discovery do not create a request", async () => {
    for (const reason of ["not_found", "unsupported", "unavailable"] as const) {
      const { graph, discoveryFailures, spaces, own } = world();
      discoveryFailures.set(B, reason);
      const result = await graph.ask(A, B, "friend");
      expect(result.ok).toBe(false);
      expect(spaces.size).toBe(0);
      expect(own.has(`${A} sh.unset.graph.friend ${B}`)).toBe(false);
    }
  });

  test("repeating a pending request preserves its identity and original creation time", async () => {
    const { graph, own, spaces } = world();
    await graph.ask(A, B, "friend");
    const first = friendOf(own, A, B);
    expect(typeof first.requestId).toBe("string");
    await graph.ask(A, B, "friend");
    expect(friendOf(own, A, B)).toEqual(first);
    expect(requestLeft(spaces, A, B)).toMatchObject({
      requestId: first.requestId,
      createdAt: first.createdAt,
    });
  });

  test("acceptance requires an actual request from the named peer", async () => {
    const { graph, list } = world();
    expect((await graph.answer(B, A, true)).ok).toBe(false);
    expect((await graph.answer(A, A, true)).ok).toBe(false);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
  });

  test("a blocked request cannot be accepted", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "friend");
    await graph.block(B, A);
    expect((await graph.answer(B, A, true)).ok).toBe(false);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
  });

  test("unfriending revokes local access despite remote failure and retries from portable state", async () => {
    const { graph, ports, list, own } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.inbox(A);
    const put = ports.foreign.put.bind(ports.foreign);
    const remove = ports.foreign.remove.bind(ports.foreign);
    ports.foreign.put = async () => ({ ok: false, failure: "pds_unreachable" });
    ports.foreign.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    expect((await graph.end(A, B, "friend")).ok).toBe(true);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(underWay(own, A)).not.toEqual([]);
    ports.foreign.put = put;
    ports.foreign.remove = remove;
    // A new graph instance stands in for another client or a restarted worker.
    const restarted = createGraph(ports);
    expect((await restarted.reconcile(A)).ok).toBe(true);
    await restarted.reconcile(B);
    expect(await restarted.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    expect(underWay(own, A)).toEqual([]);
  });

  test("a delivery left in the journal puts the member on the worker's queue, and a delivered one does not", async () => {
    const { graph, ports, pending } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    expect(pending).toEqual([]);
    ports.foreign.put = async () => ({ ok: false, failure: "pds_unreachable" });
    ports.foreign.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    expect((await graph.end(A, B, "friend")).ok).toBe(true);
    expect(pending).toEqual([A]);
  });

  /** Two friends, and `ports` that stop for good after `writes` of them, as when the process dies there. */
  async function friendsUntil(writes: number) {
    const w = world();
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, true);
    await w.graph.inbox(A);
    let left = writes;
    let killed = false;
    const cut = <T extends object>(port: T): T =>
      new Proxy(port, {
        get: (target, key) => {
          const call = Reflect.get(target, key) as unknown;
          if (typeof call !== "function" || !["put", "remove", "add", "bar"].includes(String(key))) return call;
          return (...args: unknown[]) => {
            if (left-- > 0) return (call as (...args: unknown[]) => unknown)(...args);
            killed = true;
            return Promise.reject(new Error("killed"));
          };
        },
      });
    const { own, foreign, members, published } = w.ports;
    const dying = createGraph({
      ...w.ports,
      own: cut(own),
      foreign: cut(foreign),
      members: cut(members),
      ...(published === undefined ? {} : { published: cut(published) }),
      pending: () => Promise.reject(new Error("killed")),
    });
    return { ...w, dying, killed: () => killed };
  }

  test.each([
    ["ending a friendship", (graph: Graph) => graph.end(A, B, "friend")],
    ["blocking a friend", (graph: Graph) => graph.block(A, B)],
  ] as const)("%s that is cut off at any write leaves a visit to finish it", async (_what, change) => {
    for (let writes = 0; ; writes++) {
      const w = await friendsUntil(writes);
      const done = await change(w.dying);
      if (!w.killed()) {
        expect(done.ok).toBe(true);
        expect([...w.ahead]).toEqual([]);
        // Every write was cut once before one run went through.
        expect(writes).toBeGreaterThan(4);
        return;
      }
      if (![...w.ahead].includes(A)) throw new Error(`cut at write ${writes}, and nobody is to finish it`);
      await w.graph.reconcile(A);
      await w.graph.reconcile(A);
      await w.graph.reconcile(B);
      const [mine, theirs] = [w.list(A, "sh.unset.space.friends").has(B), w.list(B, "sh.unset.space.friends").has(A)];
      expect({ writes, mine, theirs }).toEqual({ writes, mine: false, theirs: false });
      expect(await w.ports.ended.of(A)).toEqual([]);
    }
  });

  test("public copies that could not be taken down leave a visit; a refused change leaves none", async () => {
    const { graph, own, repo, ports, ahead } = world();
    own.set(`${A} sh.unset.preferences self`, { privacy: { publicFollows: true } });
    await graph.ask(A, B, "follow");
    expect(repo.size).toBe(1);
    expect((await graph.ask(A, A, "follow")).ok).toBe(false);
    expect([...ahead]).toEqual([]);
    const published = ports.published as NonNullable<GraphPorts["published"]>;
    const remove = published.remove.bind(published);
    published.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    expect((await graph.end(A, B, "follow")).ok).toBe(true);
    expect([...ahead]).toEqual([A]);
    published.remove = remove;
    await graph.reconcile(A);
    expect(repo.size).toBe(0);
  });

  test("a failed local revocation is reported and can be completed by retry", async () => {
    const { graph, ports, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.inbox(A);
    const remove = ports.members.remove.bind(ports.members);
    ports.members.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    expect(await graph.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: true } });
    ports.members.remove = remove;
    await graph.reconcile(A);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
  });

  test("legacy and unrelated notices cannot accept or end a versioned friendship", async () => {
    const { graph, own, spaces, list } = world();
    await graph.ask(A, B, "friend");
    const requestId = friendOf(own, A, B).requestId;
    expect(typeof requestId).toBe("string");
    const notice = (key: string, kind: string, id?: string) =>
      spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice ${key}`, {
        $type: "sh.unset.graph.notice",
        subject: A,
        kind,
        createdAt: "2099-01-01T00:00:00.000Z",
        ...(id === undefined ? {} : { requestId: id }),
      });
    notice("legacy-accept", "friend-accepted");
    notice("wrong-accept", "friend-accepted", "some-other-request");
    await graph.sync(A, B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    await graph.answer(B, A, true);
    await graph.sync(A, B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    notice("legacy-end", "friend-ended");
    notice("wrong-end", "friend-ended", "some-other-request");
    await graph.sync(A, B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
  });

  test("a delayed acceptance cannot resurrect a locally ended request", async () => {
    const { graph, spaces, own, list } = world();
    await graph.ask(A, B, "friend");
    const requestId = friendOf(own, A, B).requestId;
    expect(typeof requestId).toBe("string");
    await graph.end(A, B, "friend");
    spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice delayed`, {
      $type: "sh.unset.graph.notice",
      subject: A,
      kind: "friend-accepted",
      requestId,
      createdAt: "2099-01-01T00:00:00.000Z",
    });
    await graph.sync(A, B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
  });

  test("an end arriving before its acceptance keeps the same attempt ended", async () => {
    const { graph, spaces, own, list } = world();
    await graph.ask(A, B, "friend");
    const requestId = friendOf(own, A, B).requestId;
    expect(typeof requestId).toBe("string");
    for (const [key, kind] of [
      ["first", "friend-ended"],
      ["second", "friend-accepted"],
    ] as const) {
      spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice ${key}`, {
        $type: "sh.unset.graph.notice",
        subject: A,
        kind,
        requestId,
        createdAt: "2099-01-01T00:00:00.000Z",
      });
    }
    await graph.sync(A, B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
  });

  test("acceptance retries preserve the accepted attempt and do not duplicate notices", async () => {
    const { graph, own, spaces } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    const accepted = friendOf(own, B, A);
    const notices = [...spaces.keys()].filter((key) => key.startsWith(`${inboxOf(A)} ${B} sh.unset.graph.notice `));
    await graph.answer(B, A, true);
    expect(friendOf(own, B, A)).toEqual(accepted);
    expect([...spaces.keys()].filter((key) => key.startsWith(`${inboxOf(A)} ${B} sh.unset.graph.notice `))).toEqual(
      notices,
    );
  });

  test("crossed requests stay pending until explicit acceptance and then converge", async () => {
    const { graph, own } = world();
    await graph.ask(A, B, "friend");
    await graph.ask(B, A, "friend");
    await graph.reconcile(A);
    await graph.reconcile(B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
    expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "pending" });
    await graph.answer(A, B, true);
    await graph.answer(B, A, true);
    await graph.reconcile(A);
    await graph.reconcile(B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "accepted" });
    expect(friendOf(own, A, B).requestId).toBe(friendOf(own, B, A).requestId);
  });

  test("a local persistence failure cannot report a successful request", async () => {
    const { graph, ports } = world();
    ports.own.put = async () => ({ ok: false, failure: "pds_unreachable" });
    expect((await graph.ask(A, B, "friend")).ok).toBe(false);
  });

  test("either side can explicitly accept crossed requests without a second answer", async () => {
    for (const accepter of [A, B]) {
      const { graph, own, list } = world();
      await graph.ask(A, B, "friend");
      await graph.ask(B, A, "friend");
      const peer = accepter === A ? B : A;
      expect((await graph.answer(accepter, peer, true)).ok).toBe(true);
      await graph.reconcile(A);
      await graph.reconcile(B);
      expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
      expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "accepted" });
      expect(friendOf(own, A, B).requestId).toBe(friendOf(own, B, A).requestId);
      expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
      expect([...list(B, "sh.unset.space.friends")]).toEqual([A]);
    }
  });

  test("a failed local acceptance write cannot report success or grant access", async () => {
    const { graph, ports, list } = world();
    await graph.ask(A, B, "friend");
    ports.own.put = async () => ({ ok: false, failure: "pds_unreachable" });
    expect((await graph.answer(B, A, true)).ok).toBe(false);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
  });

  test("an ending before acceptance also terminates crossed requests", async () => {
    for (const accepter of [A, B]) {
      const { graph, list } = world();
      const peer = accepter === A ? B : A;
      await graph.ask(A, B, "friend");
      await graph.ask(B, A, "friend");
      await graph.answer(accepter, peer, true);
      // The peer has not synchronized its acceptance when the accepter withdraws.
      await graph.end(accepter, peer, "friend");
      await graph.reconcile(peer);
      expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
      expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
      expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
      expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    }
  });

  test("acceptance delivery survives a restart without another answer", async () => {
    const { graph, ports, list, own } = world();
    await graph.ask(A, B, "friend");
    const working = { ...ports.foreign };
    ports.foreign.put = async () => ({ ok: false, failure: "pds_unreachable" });
    ports.foreign.create = async () => ({ ok: false, failure: "pds_unreachable" });
    await graph.answer(B, A, true);
    expect(underWay(own, B)).not.toEqual([]);
    Object.assign(ports.foreign, working);
    const restarted = createGraph(ports);
    await restarted.reconcile(B);
    await restarted.reconcile(A);
    expect(await restarted.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    expect(await restarted.side(B, A, "friend")).toEqual({ ok: true, value: "accepted" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([A]);
  });

  test("a durable acceptance repairs its answer after the initial answer write fails", async () => {
    const { graph, ports, own } = world();
    await graph.ask(A, B, "friend");
    const put = ports.own.put.bind(ports.own);
    ports.own.put = (did, collection, key, value) =>
      collection === "sh.unset.graph.answer"
        ? Promise.resolve({ ok: false, failure: "pds_unreachable" })
        : put(did, collection, key, value);
    expect((await graph.answer(B, A, true)).ok).toBe(false);
    ports.own.put = put;
    const restarted = createGraph(ports);
    expect((await restarted.reconcile(B)).ok).toBe(true);
    await restarted.reconcile(A);
    expect(await restarted.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    expect(object(own.get(`${B} sh.unset.graph.answer friend:${A}`))).toMatchObject({
      subject: A,
      answer: "approved",
      requestId: friendOf(own, A, B).requestId,
    });
    const inbox = await restarted.inbox(B);
    expect(inbox.ok && inbox.value.requests).toEqual([]);
  });

  test("ending a partially persisted approval cancels its queued acceptance", async () => {
    for (const failedCollection of ["sh.unset.graph.answer", "sh.unset.graph.friend"]) {
      const { graph, ports, own, list } = world();
      await graph.ask(A, B, "friend");
      const put = ports.own.put.bind(ports.own);
      ports.own.put = (did, collection, key, value) =>
        did === B && collection === failedCollection
          ? Promise.resolve({ ok: false, failure: "pds_unreachable" })
          : put(did, collection, key, value);
      expect((await graph.answer(B, A, true)).ok).toBe(false);
      expect(own.has(`${B} sh.unset.graph.friend ${A}`)).toBe(false);
      expect(
        [...own].some(
          ([key, value]) => key.startsWith(`${B} sh.unset.graph.delivery `) && object(value).kind === "friend-accepted",
        ),
      ).toBe(true);
      ports.own.put = put;
      expect((await graph.end(B, A, "friend")).ok).toBe(true);
      const restarted = createGraph(ports);
      await restarted.reconcile(B);
      await restarted.reconcile(A);
      expect(await restarted.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
      expect(await restarted.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
      expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
      expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
      expect(
        [...own].some(
          ([key, value]) => key.startsWith(`${B} sh.unset.graph.delivery `) && object(value).kind === "friend-accepted",
        ),
      ).toBe(false);
    }
  });

  /** A and B, friends on both sides, with the friendships of each published. */
  async function published() {
    const w = world();
    for (const did of [A, B]) w.own.set(`${did} sh.unset.preferences self`, { privacy: { publicFriends: true } });
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, true);
    await w.graph.reconcile(A);
    expect([w.repo.has(copyOf(A, B)), w.repo.has(copyOf(B, A))]).toEqual([true, true]);
    return w;
  }
  const copyOf = (me: Did, other: Did) => `${me} sh.unset.graph.friend ${other}`;
  const sides = async (w: ReturnType<typeof world>) =>
    (await Promise.all([w.graph.side(A, B, "friend"), w.graph.side(B, A, "friend")])).map((s) => s.ok && s.value);
  const NO_ANSWER = { ok: false, failure: "pds_unreachable" } as const;

  test("a friendship ended while the member's server is away has ended for both, and in what either publishes", async () => {
    const w = await published();
    const put = w.ports.own.put.bind(w.ports.own);
    w.ports.own.put = (did, ...record) => (did === A ? Promise.resolve(NO_ANSWER) : put(did, ...record));
    expect(await w.graph.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: true } });
    expect(await sides(w)).toEqual(["none", "none"]);
    await w.graph.publish(A);
    await w.graph.publish(B);
    expect([w.repo.has(copyOf(A, B)), w.repo.has(copyOf(B, A))]).toEqual([false, false]);
    w.ports.own.put = put;
    await w.graph.reconcile(A);
    await w.graph.reconcile(B);
    expect(await w.ports.ended.of(A)).toEqual([]);
    expect(await sides(w)).toEqual(["none", "none"]);
    expect([...w.list(A, "sh.unset.space.friends"), ...w.list(B, "sh.unset.space.friends")]).toEqual([]);
  });

  test("a friendship ends on the other side too when the notice of it never arrives", async () => {
    const w = await published();
    w.ports.foreign.put = () => Promise.resolve(NO_ANSWER);
    expect(await w.graph.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: false } });
    expect(await sides(w)).toEqual(["none", "none"]);
    await w.graph.reconcile(B);
    expect([...w.list(B, "sh.unset.space.friends")]).toEqual([]);
    expect(await w.ports.ended.of(A)).toEqual([]);
    expect(w.repo.has(copyOf(B, A))).toBe(false);
  });

  test("friends again before the other side heard of the ending stay friends", async () => {
    const w = await published();
    await w.graph.end(A, B, "friend");
    expect(await w.ports.ended.of(A)).toMatchObject([{ state: "settling" }]);
    await w.graph.ask(A, B, "friend");
    expect((await w.graph.answer(B, A, true)).ok).toBe(true);
    for (const did of [A, B, A, B]) await w.graph.reconcile(did);
    expect(await sides(w)).toEqual(["accepted", "accepted"]);
    expect(await w.ports.ended.of(A)).toEqual([]);
    expect([w.repo.has(copyOf(A, B)), w.repo.has(copyOf(B, A))]).toEqual([true, true]);
  });

  test("the other person can ask again while an ending is unfinished, and is no friend until it is answered", async () => {
    const w = await published();
    const put = w.ports.own.put.bind(w.ports.own);
    w.ports.own.put = (did, ...record) => (did === A ? Promise.resolve(NO_ANSWER) : put(did, ...record));
    await w.graph.end(A, B, "friend");
    expect(await w.graph.ask(B, A, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    w.ports.own.put = put;
    await w.graph.reconcile(A);
    expect(await sides(w)).toEqual(["none", "pending"]);
    expect((await w.graph.answer(A, B, true)).ok).toBe(true);
    for (const did of [B, A, B]) await w.graph.reconcile(did);
    expect(await sides(w)).toEqual(["accepted", "accepted"]);
  });

  test("a request withdrawn while the asker's server is away is not shown, accepted or made a friendship", async () => {
    const w = world();
    await w.graph.ask(A, B, "friend");
    const put = w.ports.own.put.bind(w.ports.own);
    w.ports.own.put = (did, ...record) => (did === A ? Promise.resolve(NO_ANSWER) : put(did, ...record));
    await w.graph.end(A, B, "friend");
    const inbox = await w.graph.inbox(B);
    expect(inbox.ok && inbox.value.requests).toEqual([]);
    expect(await w.graph.answer(B, A, true)).toEqual({ ok: false, failure: "friendship_changed" });
    expect([...w.own.keys()].filter((key) => key.startsWith(`${B} `))).toEqual([]);
  });

  test("an approval that was cut off lets nobody in once its request is being withdrawn", async () => {
    const w = world();
    await w.graph.ask(A, B, "friend");
    const add = w.ports.members.add.bind(w.ports.members);
    w.ports.members.add = () => Promise.resolve(NO_ANSWER);
    await w.graph.answer(B, A, true);
    w.ports.members.add = add;
    const put = w.ports.own.put.bind(w.ports.own);
    w.ports.own.put = (did, ...record) => (did === A ? Promise.resolve(NO_ANSWER) : put(did, ...record));
    await w.graph.end(A, B, "friend");
    await w.graph.reconcile(B);
    expect([...w.list(B, "sh.unset.space.friends")]).toEqual([]);
    w.ports.own.put = put;
    for (const did of [A, B]) await w.graph.reconcile(did);
    expect([...w.list(B, "sh.unset.space.friends")]).toEqual([]);
    expect(await sides(w)).toEqual(["none", "none"]);
  });

  test("an acceptance that arrives while its request is being withdrawn lets nobody in", async () => {
    const w = world();
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, true);
    const remove = w.ports.members.remove.bind(w.ports.members);
    w.ports.members.remove = () => Promise.resolve(NO_ANSWER);
    const list = w.ports.own.list.bind(w.ports.own);
    w.ports.own.list = () => Promise.resolve(NO_ANSWER);
    await w.graph.end(A, B, "friend");
    w.ports.own.list = list;
    await w.graph.sync(A, B);
    expect([...w.list(A, "sh.unset.space.friends")]).toEqual([]);
    w.ports.members.remove = remove;
    for (const did of [A, B]) await w.graph.reconcile(did);
    expect(await sides(w)).toEqual(["none", "none"]);
  });

  test("a friendship another app makes before an ending is finished stays, and counts for nothing until the member asks", async () => {
    const w = await published();
    const put = w.ports.own.put.bind(w.ports.own);
    w.ports.own.put = () => Promise.resolve(NO_ANSWER);
    await w.graph.end(A, B, "friend");
    w.ports.own.put = put;
    const made = { state: "accepted", subject: B, requestId: "elsewhere", createdAt: "2027-01-01T00:00:00Z" };
    w.own.set(`${A} sh.unset.graph.friend ${B}`, made);
    await w.graph.reconcile(A);
    expect(w.own.get(`${A} sh.unset.graph.friend ${B}`)).toEqual(made);
    expect(await sides(w)).toEqual(["none", "none"]);
    expect(await w.graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "accepted" } });
    expect(await w.ports.ended.of(A)).toEqual([]);
  });

  test("a new request finishes failed local withdrawal before replacing its tombstone", async () => {
    const { graph, ports, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.reconcile(A);
    const remove = ports.members.remove.bind(ports.members);
    ports.members.remove = () => Promise.resolve({ ok: false, failure: "pds_unreachable" });
    expect(await graph.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: true } });
    expect((await graph.ask(A, B, "friend")).ok).toBe(false);
    ports.members.remove = remove;
    expect((await graph.ask(A, B, "friend")).ok).toBe(true);
    await graph.reconcile(A);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
  });

  test("withdrawing an unsynchronized crossed request revokes the accepter's access", async () => {
    for (const [first, second] of [
      [A, B],
      [B, A],
    ] as const) {
      const { graph, list } = world();
      await graph.ask(first, second, "friend");
      await graph.ask(second, first, "friend");
      await graph.answer(first, second, true);
      await graph.end(second, first, "friend");
      await graph.reconcile(first);
      await graph.reconcile(second);
      expect(await graph.side(first, second, "friend")).toEqual({ ok: true, value: "none" });
      expect(await graph.side(second, first, "friend")).toEqual({ ok: true, value: "none" });
      expect([...list(first, "sh.unset.space.friends")]).toEqual([]);
      expect([...list(second, "sh.unset.space.friends")]).toEqual([]);
    }
  });

  test("a withdrawal of a crossed request ends the access on the next try when taking it away failed", async () => {
    const { graph, ports, own, list } = world();
    await graph.ask(A, B, "friend");
    await graph.ask(B, A, "friend");
    const theirs = friendOf(own, B, A).requestId;
    await graph.answer(A, B, true);
    expect(friendOf(own, A, B).requestId).not.toBe(theirs);
    await graph.end(B, A, "friend");
    const members = ports.members as { remove: GraphPorts["members"]["remove"] };
    const remove = members.remove;
    members.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    expect(await graph.sync(A, B)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
    members.remove = remove;
    expect((await graph.sync(A, B)).ok).toBe(true);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    // The same notice changes nothing in a friendship made since.
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    expect((await graph.sync(A, B)).ok).toBe(true);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
  });

  test("replayed acceptance preserves the peer attempt needed to end crossed requests", async () => {
    const { graph, own, spaces, list } = world();
    await graph.ask(A, B, "friend");
    await graph.ask(B, A, "friend");
    const peerRequestId = friendOf(own, B, A).requestId;
    await graph.answer(A, B, true);
    const accepted = friendOf(own, A, B);
    expect(accepted.peerRequestId).toBe(peerRequestId);
    spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice duplicate`, {
      $type: "sh.unset.graph.notice",
      subject: A,
      kind: "friend-accepted",
      requestId: accepted.requestId,
      peerRequestId: accepted.requestId,
      createdAt: "2099-01-01T00:00:00.000Z",
    });
    await graph.sync(A, B);
    expect(friendOf(own, A, B).peerRequestId).toBe(peerRequestId);
    await graph.end(A, B, "friend");
    await graph.reconcile(B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
  });

  test("retrying an old ending cannot revoke a newer friendship", async () => {
    const { graph, ports, own, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.inbox(A);
    const oldId = friendOf(own, A, B).requestId;
    const put = ports.foreign.put.bind(ports.foreign);
    ports.foreign.put = async () => ({ ok: false, failure: "pds_unreachable" });
    await graph.end(A, B, "friend");
    ports.foreign.put = put;
    await graph.end(B, A, "friend");
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.reconcile(A);
    await graph.reconcile(B);
    expect(friendOf(own, A, B).requestId).not.toBe(oldId);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "accepted" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([A]);
  });

  test("a fresh request can be accepted before the recipient has synchronized the old ending", async () => {
    const { graph, own } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, true);
    await graph.reconcile(A);
    const oldId = friendOf(own, A, B).requestId;
    await graph.end(A, B, "friend");
    await graph.ask(A, B, "friend");
    expect((await graph.answer(B, A, true)).ok).toBe(true);
    await graph.reconcile(A);
    await graph.reconcile(B);
    expect(friendOf(own, A, B).requestId).not.toBe(oldId);
    expect(friendOf(own, A, B).requestId).toBe(friendOf(own, B, A).requestId);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "accepted" });
  });

  test("sync cannot grant friendship access to a blocked peer", async () => {
    const { graph, own, spaces, list } = world();
    await graph.ask(A, B, "friend");
    const requestId = friendOf(own, A, B).requestId;
    await graph.block(A, B);
    spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.notice blocked-accept`, {
      $type: "sh.unset.graph.notice",
      subject: A,
      kind: "friend-accepted",
      requestId,
      createdAt: "2099-01-01T00:00:00.000Z",
    });
    await graph.sync(A, B);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect([...list(A, "sh.unset.space.friends")]).toEqual([]);
  });
});

describe("bringing a relationship up to date from what the other account left", () => {
  /**
   * B's side with A, whose host answers the next list of its notices as it was asked, but only at `release`: a
   * member's own step comes in between.
   */
  function held() {
    const w = world();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached = () => {};
    const waiting = new Promise<void>((resolve) => (reached = resolve));
    let waited = false;
    let tail: Promise<unknown> = Promise.resolve();
    const graph = createGraph({
      ...w.ports,
      serialize: (_did, work) => {
        const run = tail.then(work);
        tail = run.catch(() => undefined);
        return run;
      },
      reader: {
        ...w.ports.reader,
        list: async (...args) => {
          const left = await w.ports.reader.list(...args);
          if (!waited) {
            waited = true;
            reached();
            await gate;
          }
          return left;
        },
      },
    });
    return { ...w, graph, release, waiting };
  }
  const notice = (kind: string, requestId?: unknown) => ({
    subject: B,
    kind,
    createdAt: "2026-12-02T00:00:00.000Z",
    ...(requestId === undefined ? {} : { requestId }),
  });

  test("a request accepted meanwhile stays accepted, whatever an earlier attempt's ending says", async () => {
    const w = held();
    await w.graph.ask(A, B, "friend");
    const first = friendOf(w.own, A, B).requestId;
    await w.graph.end(A, B, "friend");
    await w.graph.ask(A, B, "friend");
    w.spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice k1`, notice("friend-ended", first));
    const synced = w.graph.sync(B, A);
    await Bun.sleep(5);
    expect(await w.graph.answer(B, A, true)).toEqual({ ok: true, value: undefined });
    w.release();
    expect((await synced).ok).toBe(true);
    expect(await w.graph.side(B, A, "friend")).toEqual({ ok: true, value: "accepted" });
    expect([...w.list(B, "sh.unset.space.friends")]).toEqual([A]);
  });

  test.each([
    ["ended", (w: ReturnType<typeof held>) => w.graph.end(B, A, "friend")],
    ["blocked", (w: ReturnType<typeof held>) => w.graph.block(B, A)],
  ])("a friendship %s meanwhile is not made again by the acceptance that was read before", async (_what, step) => {
    const w = held();
    await w.graph.ask(B, A, "friend");
    const { requestId } = friendOf(w.own, B, A);
    w.spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice k1`, notice("friend-accepted", requestId));
    const synced = w.graph.sync(B, A);
    await Bun.sleep(5);
    expect((await step(w)).ok).toBe(true);
    w.release();
    expect((await synced).ok).toBe(true);
    expect(await w.graph.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
    expect([...w.list(B, "sh.unset.space.friends")]).toEqual([]);
  });

  // A's friend request waits in B's inbox, withdrawn, as when A's host took the notice but not the removal.
  async function withdrawn(w: ReturnType<typeof held>) {
    await w.graph.ask(A, B, "friend");
    const { requestId } = friendOf(w.own, A, B);
    w.spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice k1`, notice("friend-ended", requestId));
    return requestId;
  }
  const naming = (w: ReturnType<typeof held>) =>
    [...w.own].filter(([key, value]) => key.startsWith(`${B} `) && JSON.stringify([key, value]).includes(A));
  const between = [
    [
      "blocked and unblocked",
      async (w: ReturnType<typeof held>) => {
        await w.graph.block(B, A);
        await w.graph.unblock(B, A);
      },
    ],
    [
      "erased, and back,",
      async (w: ReturnType<typeof held>) => {
        for (const key of [...w.own.keys()]) if (key.startsWith(`${B} `)) w.own.delete(key);
      },
    ],
  ] as const;
  const reads = [
    ["view", (w: ReturnType<typeof held>) => w.graph.sync(B, A)],
    ["page load", (w: ReturnType<typeof held>) => w.graph.inbox(B)],
    ["worker's visit", (w: ReturnType<typeof held>) => w.graph.reconcile(B)],
  ] as const;

  for (const [what, step] of between)
    test.each(reads)(
      `a member ${what} during a %s gets no record from the withdrawal it had read`,
      async (_what, read) => {
        const w = held();
        await withdrawn(w);
        const reading = read(w);
        await w.waiting;
        await step(w);
        w.release();
        expect((await reading).ok).toBe(true);
        // Lifting a block leaves the member's own answer to what was asked until then, which names no request.
        const left = naming(w).map(([key, value]) => [key, object(value).answer]);
        const lifted = [`${B} sh.unset.graph.answer friend:${A}`, "denied"];
        expect(left).toEqual(what === "blocked and unblocked" ? [lifted] : []);
      },
    );

  test("a withdrawn request that still lies in the inbox is neither shown nor accepted", async () => {
    const w = held();
    w.release();
    await withdrawn(w);
    expect(await w.graph.inbox(B)).toMatchObject({ ok: true, value: { requests: [] } });
    expect(await w.graph.answer(B, A, true)).toEqual({ ok: false, failure: "friendship_changed" });
    expect([...w.list(B, "sh.unset.space.friends")]).toEqual([]);
    expect(naming(w)).toEqual([]);
    // A new request is another attempt, and stands.
    await w.graph.end(A, B, "friend");
    await w.graph.ask(A, B, "friend");
    expect(await w.graph.inbox(B)).toMatchObject({ ok: true, value: { requests: [{ did: A, kind: "friend" }] } });
    expect((await w.graph.answer(B, A, true)).ok).toBe(true);
    expect([...w.list(B, "sh.unset.space.friends")]).toEqual([A]);
  });

  test("a request is not shown while what its sender left beside it cannot be read", async () => {
    const w = world();
    await w.graph.ask(A, B, "friend");
    const { requestId } = friendOf(w.own, A, B);
    const reader = w.ports.reader as { list: GraphPorts["reader"]["list"] };
    const list = reader.list;
    reader.list = async (...args) =>
      args[3] === "sh.unset.friendship.request" ? list(...args) : { ok: false, reason: "not_found" };
    expect(await w.graph.inbox(B)).toMatchObject({ ok: true, value: { requests: [{ did: A }] } });
    w.spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice k1`, notice("friend-ended", requestId));
    reader.list = async () => ({ ok: false, reason: "unavailable" });
    expect(await w.graph.inbox(B)).toMatchObject({ ok: true, value: { requests: [] } });
    expect(await w.graph.reconcile(B)).toEqual({ ok: true, value: UNREAD });
    reader.list = list;
    expect(await w.graph.inbox(B)).toMatchObject({ ok: true, value: { requests: [] } });
  });

  test("a withdrawal ends an acceptance the member had only begun, before it admits anyone", async () => {
    const w = held();
    w.release();
    const requestId = await withdrawn(w);
    w.own.set(`${B} sh.unset.graph.delivery j1`, {
      subject: A,
      kind: "friend-accepted",
      createdAt: "2026-12-01T00:00:00.000Z",
      requestId,
      responseTo: requestId,
      peerRequestId: requestId,
    });
    await w.graph.inbox(B);
    const members = w.ports.members as { add: GraphPorts["members"]["add"] };
    const add = members.add;
    const admitted: string[] = [];
    members.add = (did, type, dids) => (admitted.push(...dids), add(did, type, dids));
    await w.graph.reconcile(B);
    expect(admitted).toEqual([]);
    expect(await w.graph.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
    expect(underWay(w.own, B)).toEqual([]);
  });

  test("a follow ended meanwhile is not made again by the acceptance that was read before", async () => {
    const w = held();
    w.own.set(`${B} sh.unset.graph.follow ${A}`, { state: "pending", createdAt: "2026-12-01T00:00:00Z" });
    w.spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice k1`, notice("follow-accepted"));
    const synced = w.graph.sync(B, A);
    await Bun.sleep(5);
    await w.graph.end(B, A, "follow");
    w.release();
    expect((await synced).ok).toBe(true);
    expect(await w.graph.side(B, A, "follow")).toEqual({ ok: true, value: "none" });
  });

  test("ending a friendship waits for an acceptance that is being written, and ends it", async () => {
    const w = held();
    w.release();
    await w.graph.ask(B, A, "friend");
    const { requestId } = friendOf(w.own, B, A);
    w.spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice k1`, notice("friend-accepted", requestId));
    let write = () => {};
    const writing = new Promise<void>((resolve) => (write = resolve));
    const own = w.ports.own as { put: GraphPorts["own"]["put"] };
    const put = own.put;
    own.put = async (...args) => {
      if (object(args[3]).state === "accepted") await writing;
      return put(...args);
    };
    const synced = w.graph.sync(B, A);
    await Bun.sleep(5);
    const ended = w.graph.end(B, A, "friend");
    await Bun.sleep(5);
    write();
    await Promise.all([synced, ended]);
    expect(await w.graph.side(B, A, "friend")).toEqual({ ok: true, value: "none" });
    expect([...w.list(B, "sh.unset.space.friends")]).toEqual([]);
  });

  test("a host that does not answer is given up on after three seconds", async () => {
    const w = held();
    jest.useFakeTimers();
    try {
      let answered: unknown = "waiting";
      void w.graph.sync(B, A).then((result) => (answered = result));
      for (let turn = 0; turn < 50; turn++) await Promise.resolve();
      jest.advanceTimersByTime(3_000);
      for (let turn = 0; turn < 50; turn++) await Promise.resolve();
      expect(answered).toEqual({ ok: false, failure: "pds_unreachable" });
    } finally {
      jest.useRealTimers();
      w.release();
    }
  });
});

/** `count` accounts, and their names a page at a time as a space host lists them. */
const crowd = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    const letters = [...String(i)].map((digit) => "bcdefghijk"[Number(digit)]).join("");
    return `did:plc:${letters.padStart(24, "a")}` as Did;
  });

describe("reading the inbox from other people's hosts", () => {
  /** B's graph with a per-member lock, and a reader whose reads wait for `release`. */
  function slowWorld() {
    const w = world();
    let tail = Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ports: GraphPorts = {
      ...w.ports,
      serialize: (_did, work) => {
        const run = tail.then(work);
        tail = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
      reader: { ...w.ports.reader, read: async (...args) => (await gate, w.ports.reader.read(...args)) },
    };
    return { ...w, graph: createGraph(ports), release, ports };
  }

  test("a slow host does not hold the member's lock: a block goes through while the inbox waits", async () => {
    const { graph, release } = slowWorld();
    await graph.ask(A, B, "friend");
    const reading = graph.inbox(B);
    const blocked = await Promise.race([graph.block(B, C), Bun.sleep(300).then(() => "stuck")]);
    expect(blocked).toEqual({ ok: true, value: { waiting: false } });
    release();
    await reading;
  });

  test("the people chosen are read while another of the member's changes is still running", async () => {
    const w = world();
    let release = () => {};
    const running = new Promise<void>((resolve) => (release = resolve));
    let tail: Promise<unknown> = Promise.resolve();
    const graph = createGraph({
      ...w.ports,
      serialize: (_did, work) => {
        const run = tail.then(work);
        tail = run.then(() => running);
        return run;
      },
    });
    expect(await graph.choose(A, B, true)).toEqual({ ok: true, value: { waiting: false } });
    const read = await Promise.race([graph.chosen(A), Bun.sleep(300).then(() => "stuck")]);
    release();
    expect(read).toEqual({ ok: true, value: [B] });
  });

  test("a writer's host that fails costs that writer's reads, not the inbox, which says that it is incomplete", async () => {
    const w = world();
    await w.graph.ask(A, B, "friend");
    const graph = createGraph({
      ...w.ports,
      reader: {
        ...w.ports.reader,
        read: () => Promise.reject(new Error("tarpit")),
        list: () => Promise.reject(new Error("tarpit")),
      },
    });
    expect(await graph.inbox(B)).toEqual({ ok: true, value: { requests: [], notices: [], incomplete: true } });
  });

  test("a page load gives up on a host that never answers, which reconcile waits for", async () => {
    const { graph, release } = slowWorld();
    await graph.ask(A, B, "friend");
    jest.useFakeTimers();
    try {
      let answered: unknown = "waiting";
      void graph.inbox(B).then((load) => (answered = load));
      for (let turn = 0; turn < 50; turn++) await Promise.resolve();
      expect(answered).toBe("waiting");
      jest.advanceTimersByTime(5_000);
      for (let turn = 0; turn < 50; turn++) await Promise.resolve();
      expect(answered).toEqual({ ok: true, value: { requests: [], notices: [], incomplete: true } });
      let visited: unknown = "waiting";
      const visit = graph.reconcile(B).then((result) => (visited = result));
      jest.advanceTimersByTime(20_000);
      for (let turn = 0; turn < 50; turn++) await Promise.resolve();
      expect(visited).toBe("waiting");
      release();
      await visit;
      expect(JSON.stringify(visited)).toContain(A);
    } finally {
      jest.useRealTimers();
    }
  });

  test("past the time budget no further writers are read", async () => {
    const w = world();
    const writers = Array.from({ length: 24 }, (_, i) => `did:plc:${String(i).padStart(24, "a")}` as Did);
    let reads = 0;
    const graph = createGraph({
      ...w.ports,
      reader: {
        ...w.ports.reader,
        writers: inPages(writers),
        read: async () => {
          reads++;
          setSystemTime(Date.now() + 60_000);
          return { ok: false, reason: "not_found" };
        },
      },
    });
    try {
      expect((await graph.inbox(B)).ok).toBe(true);
    } finally {
      setSystemTime();
    }
    expect(reads).toBe(8);
  });

  test("slow writers listed first do not keep the others unread across loads that go on from each other", async () => {
    const w = world();
    const writers = Array.from({ length: 40 }, (_, i) => `did:plc:${String(i).padStart(24, "a")}` as Did);
    const seen = new Set<Did>();
    const graph = createGraph({
      ...w.ports,
      reader: {
        ...w.ports.reader,
        writers: inPages(writers),
        read: async (_viewer, _space, repo) => {
          seen.add(repo);
          if (writers.indexOf(repo) < 8) setSystemTime(Date.now() + 60_000);
          return { ok: false, reason: "not_found" };
        },
      },
    });
    try {
      let cursor: string | undefined;
      do {
        setSystemTime();
        const load = await graph.inbox(B, cursor);
        cursor = load.ok ? load.value.cursor : undefined;
      } while (cursor !== undefined);
    } finally {
      setSystemTime();
    }
    expect(seen.size).toBe(40);
  });

  /** Runs `reconcile` as the worker does while it answers "come soon", at most `most` times, from the place `from` on. */
  async function runs(graph: ReturnType<typeof createGraph>, most: number, from?: string) {
    let value: string | null = null;
    let place = from;
    for (let run = 0; run < most && value === null; run++) {
      const visit = await graph.reconcile(B, place);
      if (!visit.ok) throw new Error(visit.failure);
      value = visit.value;
      place = visit.place;
    }
    return value;
  }

  test("reconcile reads every writer however long it takes, a run at a time", async () => {
    const w = world();
    const writers = crowd(24);
    const seen: Did[] = [];
    const graph = createGraph({
      ...w.ports,
      reader: {
        ...w.ports.reader,
        writers: inPages(writers),
        list: async (_viewer, _space, repo, collection) => {
          if (collection !== "sh.unset.graph.notice") return { ok: true, records: [] };
          seen.push(repo);
          setSystemTime(Date.now() + 60_000);
          return { ok: true, records: [] };
        },
      },
    });
    try {
      const first = await graph.reconcile(B);
      expect(first).toMatchObject({ ok: true, value: null });
      expect(seen).toEqual(writers.slice(0, 8));
      expect(await runs(graph, 10, first.place)).not.toBeNull();
    } finally {
      setSystemTime();
    }
    expect(seen).toEqual(writers);
  });

  test("a request whose answer cannot be looked up is left for later, not shown as unanswered", async () => {
    const w = world();
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, false);
    await w.graph.ask(C, B, "friend");
    const own = w.ports.own as { get: GraphPorts["own"]["get"] };
    const get = own.get;
    own.get = (did, collection, rkey) =>
      collection === "sh.unset.graph.answer" && rkey === `friend:${A}`
        ? Promise.resolve({ ok: false, failure: "pds_unreachable" })
        : get(did, collection, rkey);
    const load = await w.graph.inbox(B);
    expect(load.ok && load.value.requests.map(({ did }) => did)).toEqual([C]);
    expect(await w.graph.reconcile(B)).toEqual({ ok: false, failure: "pds_unreachable" });
    own.get = get;
    expect((await w.graph.reconcile(B)).ok).toBe(true);
  });

  test("a writer who cannot be read is told apart from one who left nothing, and holds up nobody else", async () => {
    const w = world();
    const writers = crowd(24);
    let broken = true;
    await w.graph.ask(A, B, "friend");
    const graph = createGraph({
      ...w.ports,
      reader: {
        ...w.ports.reader,
        writers: inPages([...writers, A]),
        list: async (...args) => {
          if (broken && args[2] === writers[3]) return { ok: false, reason: "unavailable" };
          if (broken && args[2] === writers[9]) throw new Error("tarpit");
          return w.ports.reader.list(...args);
        },
      },
    });
    expect(await graph.reconcile(B)).toEqual({ ok: true, value: UNREAD });
    const load = await graph.inbox(B);
    expect(load.ok && load.value.requests.map(({ did }) => did)).toEqual([A]);
    broken = false;
    expect(await runs(graph, 1)).toContain(A);
  });

  test("expensive writers, one of whom fails every time, and a restart after each run do not keep an answer out", async () => {
    const w = world();
    const strangers = crowd(20);
    const failing = strangers[0] as Did;
    const notice = (at: number) => ({
      subject: B,
      kind: "follow-accepted",
      createdAt: `2026-12-02T00:00:00.${String(at).padStart(3, "0")}Z`,
    });
    for (const did of strangers)
      for (let at = 0; at < 200; at++)
        w.spaces.set(`${inboxOf(B)} ${did} sh.unset.graph.notice k${at}`, { ...notice(at), kind: "follower-removed" });
    w.spaces.set(`${inboxOf(B)} ${failing} sh.unset.graph.notice k0`, notice(0));
    w.own.set(`${B} sh.unset.graph.follow ${failing}`, { state: "pending", createdAt: "2026-12-01T00:00:00Z" });
    w.spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice k1`, notice(1));
    w.own.set(`${B} sh.unset.graph.follow ${A}`, { state: "pending", createdAt: "2026-12-01T00:00:00Z" });
    const own = w.ports.own;
    const ports: GraphPorts = {
      ...w.ports,
      own: {
        ...own,
        get: (...args) => (setSystemTime(Date.now() + 1_800), own.get(...args)),
        put: (...args) => (args[2] === failing ? Promise.resolve({ ok: false, failure: "failed" }) : own.put(...args)),
        remove: (...args) =>
          args[2] === failing ? Promise.resolve({ ok: false, failure: "failed" }) : own.remove(...args),
      },
    };
    let value: string | null | undefined;
    let place: string | undefined;
    let visits = 0;
    try {
      for (let run = 0; run < 30 && value !== UNREAD; run++) {
        const started = Date.now();
        // Each run is a new process: only the place it was given is left of the one before.
        const visit = await createGraph(ports).reconcile(B, place);
        // One writer can take more than a run's 8 seconds, but no run takes on a second one after them.
        expect(Date.now() - started).toBeLessThan(25_000);
        value = visit.ok ? visit.value : undefined;
        place = visit.place;
        visits++;
      }
    } finally {
      setSystemTime();
    }
    expect(w.own.get(`${B} sh.unset.graph.follow ${A}`)).toMatchObject({ state: "accepted" });
    expect(visits).toBeGreaterThan(1);
    expect(value).toBe(UNREAD);
  });

  describe("with 3,000 writers, the wanted one last", () => {
    /** A's request waits behind 3,000 strangers whose hosts take 200 ms for each eight; `asked` counts reads by writer. */
    async function crowded() {
      const w = world();
      const strangers = crowd(3_000);
      const asked = new Map<Did, number>();
      await w.graph.ask(A, B, "friend");
      const graph = createGraph({
        ...w.ports,
        reader: {
          ...w.ports.reader,
          writers: inPages([...strangers, A]),
          // A writer's records are listed at the same time, so one of the lists takes the time of all.
          list: async (...args) => {
            if (args[3] !== "sh.unset.graph.notice") return w.ports.reader.list(...args);
            asked.set(args[2], (asked.get(args[2]) ?? 0) + 1);
            setSystemTime(Date.now() + 25);
            return w.ports.reader.list(...args);
          },
        },
      });
      return { ...w, graph, strangers, asked };
    }

    test("a page load answers within its time, says there is more, and the loads after it reach the request", async () => {
      const { graph, asked } = await crowded();
      const found: Did[] = [];
      let loads = 0;
      let cursor: string | undefined;
      try {
        do {
          const started = Date.now();
          const load = await graph.inbox(B, cursor);
          if (!load.ok) throw new Error(load.failure);
          expect(Date.now() - started).toBeLessThan(20_000);
          found.push(...load.value.requests.map(({ did }) => did));
          cursor = load.value.cursor;
          loads++;
        } while (cursor !== undefined);
      } finally {
        setSystemTime();
      }
      expect(found).toEqual([A]);
      expect(loads).toBeGreaterThan(1);
      expect(loads).toBeLessThan(15);
      expect(asked.size).toBe(3_001);
    });

    test("reconcile goes on where it stopped and applies what the last writer left", async () => {
      const { graph, own, spaces, asked } = await crowded();
      own.set(`${B} sh.unset.graph.follow ${A}`, { state: "pending", createdAt: "2026-12-01T00:00:00Z" });
      const notice = { subject: B, kind: "follow-accepted", createdAt: "2026-12-02T00:00:00.000Z" };
      spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.notice k1`, notice);
      try {
        const first = await graph.reconcile(B);
        expect(first).toMatchObject({ ok: true, value: null });
        expect(asked.has(A)).toBe(false);
        expect(await runs(graph, 15, first.place)).toContain(A);
      } finally {
        setSystemTime();
      }
      expect(own.get(`${B} sh.unset.graph.follow ${A}`)).toMatchObject({ state: "accepted" });
      expect([...asked.values()].every((times) => times === 1)).toBe(true);
    });

    test("3,000 blocked accounts are passed over by name in one load", async () => {
      const { graph, own, strangers, asked } = await crowded();
      for (const did of strangers) own.set(`${B} sh.unset.graph.block ${did}`, { subject: did });
      try {
        const load = await graph.inbox(B);
        expect(load.ok && load.value.requests.map(({ did }) => did)).toEqual([A]);
      } finally {
        setSystemTime();
      }
      expect([...asked.keys()]).toEqual([A]);
    });
  });

  test("a member's own steps go through while reconcile waits on a stranger's host", async () => {
    const { graph, release } = slowWorld();
    await graph.ask(A, B, "friend");
    const visit = graph.reconcile(B);
    await Bun.sleep(20);
    const blocked = await Promise.race([graph.block(B, C), Bun.sleep(300).then(() => "stuck")]);
    release();
    expect(blocked).toEqual({ ok: true, value: { waiting: false } });
    expect((await visit).ok).toBe(true);
  });
});

describe("what lets a viewer read an owner's audiences", () => {
  const seen = async (graph: Graph, viewer = A, owner = B) => {
    const read = await graph.access(viewer, owner);
    if (!read.ok) return read;
    const { closed, sides } = read.value;
    return { closed: [...closed], sides: sides.ok ? sides.value : sides.failure };
  };

  test("both sides answer as each does alone, before and after each is ended", async () => {
    const { graph } = world();
    const alone = async () => {
      const [follow, friend] = [await graph.side(A, B, "follow"), await graph.side(A, B, "friend")];
      return { follow: follow.ok && follow.value, friend: friend.ok && friend.value };
    };
    const states: unknown[] = [];
    const look = async () => {
      const read = await seen(graph);
      expect(read).toMatchObject({ sides: await alone() });
      states.push("sides" in read && read.sides);
    };
    await look();
    await graph.ask(A, B, "follow");
    await graph.ask(A, B, "friend");
    await look();
    await graph.answer(B, A, true);
    await graph.sync(A, B);
    await look();
    await graph.end(A, B, "friend");
    await graph.end(A, B, "follow");
    await look();
    expect(states).toEqual([
      { follow: "none", friend: "none" },
      { follow: "accepted", friend: "pending" },
      { follow: "accepted", friend: "accepted" },
      { follow: "none", friend: "none" },
    ]);
  });

  test("what ended is read before the records, so one finished in between is seen in them", async () => {
    const { ports } = world();
    const order: string[] = [];
    const graph = createGraph({
      ...ports,
      ended: { ...ports.ended, between: (...who) => (order.push("ended"), ports.ended.between(...who)) },
      own: { ...ports.own, getAll: (...asked) => (order.push("records"), ports.own.getAll(...asked)) },
    });
    await seen(graph);
    await graph.safety(A, B);
    expect(order).toEqual(["ended", "records", "ended", "records"]);
  });

  test("a viewer whose records cannot be read still learns what the owner took back", async () => {
    const { graph, ports, gone } = world();
    await ports.ended.begin({ actor: B, other: A, actions: ["remove_chosen"], askedAt: new Date().toISOString() });
    gone.add(A);
    expect(await seen(graph)).toEqual({ closed: ["chosen"], sides: "session_ended" });
  });

  test("a store of endings that does not answer fails it", async () => {
    const { ports } = world();
    const graph = createGraph({
      ...ports,
      ended: { ...ports.ended, between: () => Promise.reject(new Error("down")) },
    });
    expect(await graph.access(A, B)).toEqual({ ok: false, failure: "failed" });
    expect(await graph.safety(A, B)).toEqual({ ok: false, failure: "failed" });
  });
});

describe("a visit to a member whose account is inactive", () => {
  const FRIENDS = "sh.unset.space.friends";
  const friends = async (w: ReturnType<typeof world>, one: Did, other: Did) => {
    await w.graph.ask(one, other, "friend");
    expect((await w.graph.answer(other, one, true)).ok).toBe(true);
    for (const did of [one, other, one]) await w.graph.reconcile(did);
  };

  test("publishes, sends and lets in nothing, and does all of it once the account is active", async () => {
    const w = world();
    const { graph, own, repo, spaces, inactive, list } = w;
    await friends(w, A, B);
    await graph.ask(A, C, "friend");
    // A process that died left the friend off the list, the request unsent and the public copy unmade.
    list(A, FRIENDS).delete(B);
    for (const key of spaces.keys()) if (key.startsWith(`${inboxOf(C)} ${A} `)) spaces.delete(key);
    own.set(`${A} sh.unset.preferences self`, { privacy: { publicFriends: true } });
    inactive.add(A);
    for (let visits = 0; visits < 2; visits += 1) expect((await graph.reconcile(A)).ok).toBe(true);
    expect([...list(A, FRIENDS)]).toEqual([]);
    expect([...repo.keys()]).toEqual([]);
    expect([...spaces.keys()].filter((key) => key.startsWith(`${inboxOf(C)} ${A} `))).toEqual([]);
    inactive.delete(A);
    for (let visits = 0; visits < 2; visits += 1) expect((await graph.reconcile(A)).ok).toBe(true);
    expect([...list(A, FRIENDS)]).toEqual([B]);
    expect([...repo.keys()]).toEqual([`${A} sh.unset.graph.friend ${B}`]);
    expect([...spaces.keys()].filter((key) => key.startsWith(`${inboxOf(C)} ${A} `))).toHaveLength(1);
  });

  test("still takes off whoever ended it, or was ended, and their public copy", async () => {
    const w = world();
    const { graph, own, repo, inactive, list, ports } = w;
    own.set(`${A} sh.unset.preferences self`, { privacy: { publicFriends: true } });
    await friends(w, A, B);
    await friends(w, A, C);
    expect([...repo.keys()]).toHaveLength(2);
    // Alice ends one and her server is away; the other friend ends theirs from their side.
    const away = () => Promise.resolve({ ok: false as const, failure: "pds_unreachable" as const });
    await createGraph({ ...ports, members: { ...ports.members, remove: away } }).end(A, B, "friend");
    await createGraph({
      ...ports,
      own: { ...ports.own, put: (did, ...rest) => (did === A ? away() : ports.own.put(did, ...rest)) },
    }).end(C, A, "friend");
    inactive.add(A);
    for (let visits = 0; visits < 2; visits += 1) await graph.reconcile(A);
    expect([...list(A, FRIENDS)]).toEqual([]);
    expect([...repo.keys()]).toEqual([]);
  });

  test("an acceptance left in their inbox waits for their return, and is not lost", async () => {
    const w = world();
    const { graph, inactive, list } = w;
    await graph.ask(A, B, "friend");
    inactive.add(A);
    await graph.answer(B, A, true);
    for (let visits = 0; visits < 2; visits += 1) expect((await graph.reconcile(A)).ok).toBe(true);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
    expect([...list(A, FRIENDS)]).toEqual([]);
    inactive.delete(A);
    await graph.reconcile(A);
    expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "accepted" });
    expect([...list(A, FRIENDS)]).toEqual([B]);
  });

  describe("that becomes so while the visit runs", () => {
    const SENT = ["sh.unset.graph.friendRequest", "sh.unset.friendship.request"];
    const askedOf = (w: ReturnType<typeof world>) =>
      [...w.spaces.keys()].filter((key) => SENT.includes(key.split(" ")[2] as string)).map((key) => key.split(" ")[0]);
    /** Alice waits on Bob and Carol, and neither request was sent. */
    const unsent = async (portable: boolean) => {
      const w = world(true, portable);
      for (const other of [B, C]) await w.graph.ask(A, other, "friend");
      w.spaces.clear();
      return w;
    };

    test.each([false, true])("sends no request after the one that was under way (portable: %p)", async (portable) => {
      const w = await unsent(portable);
      const sending = w.ports.foreign;
      const last = <T>(sent: T) => (w.inactive.add(A), sent);
      const foreign = {
        ...sending,
        create: (...asked: Parameters<typeof sending.create>) => sending.create(...asked).then(last),
        put: (...asked: Parameters<typeof sending.put>) => sending.put(...asked).then(last),
      };
      expect((await createGraph({ ...w.ports, foreign }).reconcile(A)).ok).toBe(true);
      expect(askedOf(w)).toHaveLength(1);
      w.inactive.delete(A);
      await w.graph.reconcile(A);
      expect(new Set(askedOf(w))).toEqual(new Set([inboxOf(B), inboxOf(C)]));
    });

    test.each([false, true])(
      "sends none when that was while it waited for the lock (portable: %p)",
      async (portable) => {
        const w = await unsent(portable);
        let turns = 0;
        const serialize = <T>(_did: Did, work: () => Promise<T>) => {
          turns += 1;
          // The first turn finishes what the member ended; the second one sends.
          if (turns === 2) w.inactive.add(A);
          return work();
        };
        expect((await createGraph({ ...w.ports, serialize }).reconcile(A)).ok).toBe(true);
        expect(askedOf(w)).toEqual([]);
      },
    );

    test("says yes to nobody after the one that was under way, and still says what ended", async () => {
      const w = world();
      const { graph, inactive, list } = w;
      const D = "did:plc:dddddddddddddddddddddddd" as Did;
      w.localMembers.add(D);
      await friends(w, A, D);
      for (const other of [B, C]) await graph.ask(other, A, "friend");
      const away = () => Promise.resolve({ ok: false as const, failure: "pds_unreachable" as const });
      const cut = createGraph({ ...w.ports, foreign: { ...w.ports.foreign, put: away, create: away } });
      for (const other of [B, C]) await cut.answer(A, other, true);
      await cut.end(A, D, "friend");
      list(A, FRIENDS).clear();
      const kept = w.ports.own;
      const own = {
        ...kept,
        // An acceptance leaves the journal once it is said.
        put: async (...asked: Parameters<typeof kept.put>) => {
          if ((asked[3] as { kind?: unknown }).kind === "friend-notice" && list(A, FRIENDS).size === 1) inactive.add(A);
          return kept.put(...asked);
        },
      };
      await createGraph({ ...w.ports, own }).reconcile(A);
      expect(list(A, FRIENDS).size).toBe(1);
      await graph.reconcile(A);
      expect(list(A, FRIENDS).size).toBe(1);
      const left = underWay(w.own, A).map((key) => w.own.get(key));
      expect(left).toHaveLength(1);
      expect(left).toMatchObject([{ kind: "friend-accepted" }]);
    });

    test("lets nobody in who accepted, and takes off who ended it, when that was while the inbox was read", async () => {
      const w = world();
      const { graph, inactive, list } = w;
      await friends(w, A, C);
      await graph.ask(A, B, "friend");
      await graph.answer(B, A, true);
      await graph.end(C, A, "friend");
      const reader = {
        ...w.ports.reader,
        writers: (...asked: Parameters<typeof w.ports.reader.writers>) => {
          inactive.add(A);
          return w.ports.reader.writers(...asked);
        },
      };
      expect((await createGraph({ ...w.ports, reader }).reconcile(A)).ok).toBe(true);
      expect([...list(A, FRIENDS)]).toEqual([]);
      expect(await graph.side(A, B, "friend")).toEqual({ ok: true, value: "pending" });
      inactive.delete(A);
      await graph.reconcile(A);
      expect([...list(A, FRIENDS)]).toEqual([B]);
    });

    test.each([false, true])(
      "a request is noted but not sent when that was just before (portable: %p)",
      async (portable) => {
        const w = world(true, portable);
        const kept = w.ports.own;
        const own = {
          ...kept,
          put: (...asked: Parameters<typeof kept.put>) => {
            if (asked[1] === "sh.unset.graph.friend") w.inactive.add(A);
            return kept.put(...asked);
          },
        };
        expect((await createGraph({ ...w.ports, own }).ask(A, B, "friend")).ok).toBe(false);
        expect([askedOf(w), w.told]).toEqual([[], []]);
        w.inactive.delete(A);
        await w.graph.reconcile(A);
        expect(askedOf(w)).toEqual([inboxOf(B)]);
      },
    );

    test("nobody is put on a list when that was while it was noted that they would be", async () => {
      const w = world();
      const noted = w.ports.ended;
      const ended = {
        ...noted,
        admitting: (...asked: Parameters<typeof noted.admitting>) => {
          w.inactive.add(A);
          return noted.admitting(...asked);
        },
      };
      expect((await createGraph({ ...w.ports, ended }).choose(A, B, true)).ok).toBe(false);
      expect([...w.list(A, "sh.unset.space.chosen")]).toEqual([]);
      expect(await noted.admissions(A)).toEqual([]);
    });

    test("nothing a member asked for is made when that was while it waited for the lock", async () => {
      const w = world();
      await w.graph.ask(C, A, "friend");
      const before = [...w.own.keys(), ...w.spaces.keys()];
      w.told.length = 0;
      const waiting = createGraph({ ...w.ports, serialize: (_did, work) => (w.inactive.add(A), work()) });
      for (const asked of [
        () => waiting.ask(A, B, "follow"),
        () => waiting.ask(A, B, "friend"),
        () => waiting.answer(A, C, true),
        () => waiting.choose(A, B, true),
      ]) {
        w.inactive.clear();
        expect((await asked()).ok).toBe(false);
      }
      expect([...w.own.keys(), ...w.spaces.keys()]).toEqual(before);
      expect(w.told).toEqual([]);
    });
  });

  test("one with no inbox yet gets none, and that is no failure", async () => {
    const { ports, inactive } = world();
    const made: Did[] = [];
    const graph = createGraph({
      ...ports,
      members: { ...ports.members, ensure: (did, type) => (made.push(did), ports.members.ensure(did, type)) },
      reader: { ...ports.reader, writers: () => Promise.resolve({ ok: false, reason: "not_found" }) },
    });
    inactive.add(A);
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect(made).toEqual([]);
  });
});
