// What a member decides about somebody they ended something with: what they ended last holds until they let that person in
// again, whatever that person wrote, and none of it tells the person that they are blocked.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createGraph, type Graph, type GraphPorts } from "./graph.ts";
import { A, B, inboxOf, world } from "./test-world.ts";

type World = ReturnType<typeof world>;
const FOLLOW = "sh.unset.graph.follow";
const FRIEND = "sh.unset.graph.friend";
const DAY = "2026-12-02";
const AWAY = { ok: false, failure: "pds_unreachable" } as const;
const listed = (w: World, owner: Did, type: string) => [...w.list(owner, `sh.unset.space.${type}`)];
const left = async (w: World): Promise<unknown[]> =>
  (await w.ports.ended.between(A, B)).flatMap((row) => ("state" in row ? [[row.action, row.state]] : []));

/** A ended what they had with B, and another app wrote a newer one meanwhile: it waits for A to say which they want. */
async function inConflict(w: World, kind: "follow" | "friend") {
  const put = w.ports.own.put.bind(w.ports.own);
  const remove = w.ports.own.remove.bind(w.ports.own);
  const refuseLate = w.ports.own.refuseLate.bind(w.ports.own);
  Object.assign(w.ports.own, { put: () => AWAY, remove: () => AWAY, refuseLate: () => AWAY });
  await createGraph(w.ports).end(A, B, kind);
  Object.assign(w.ports.own, { put, remove, refuseLate });
  const made = { subject: B, state: "accepted", createdAt: `${DAY}T00:59:00.000Z` };
  w.own.set(
    `${A} ${kind === "friend" ? FRIEND : FOLLOW} ${B}`,
    kind === "friend" ? { ...made, requestId: "elsewhere" } : made,
  );
  await createGraph(w.ports).reconcile(A);
}
/** A's server answers nothing until the function it answers is called. */
function away({ ports }: World): () => void {
  const own = { ...ports.own };
  const none = (did: string, call: (...args: never[]) => unknown) =>
    ((...args: never[]) => (args[0] === did ? Promise.resolve(AWAY) : call(...args))) as never;
  for (const [name, call] of Object.entries(own)) Object.assign(ports.own, { [name]: none(A, call as never) });
  return () => void Object.assign(ports.own, own);
}

/**
 * The graph over `w`, which answers write `at` of a member's own records or lists with what `meets` does, if anything.
 * `since`: and each after it.
 */
function counted(w: World, at: number, meets: () => Promise<unknown>, since = false) {
  let writes = 0;
  const watched = <T extends object>(port: T, names: readonly string[]): T =>
    Object.fromEntries(
      Object.entries(port).map(([name, call]) => [
        name,
        async (...args: unknown[]) => {
          const met = names.includes(name) && (++writes === at || (since && writes > at)) ? await meets() : undefined;
          return met ?? (call as (...given: unknown[]) => unknown)(...args);
        },
      ]),
    ) as T;
  const graph = createGraph({
    ...w.ports,
    own: watched(w.ports.own, ["put", "remove"]),
    members: watched(w.ports.members, ["add"]),
  });
  return { graph, writes: () => writes };
}
const failingAt = (w: World, at: number) => counted(w, at, () => Promise.resolve(AWAY));
const FRIEND_CONFLICT = [["end_friendship", "conflict"]];

const befriend = async ({ graph }: World) => {
  await graph.ask(A, B, "friend");
  await graph.answer(B, A, true);
  await graph.reconcile(A);
};

describe.each([
  ["in the records of before", false],
  ["in the records other apps read", true],
])("a decision about somebody the member ended something with, %s", (_form, portable) => {
  /** A copy of the API that waits for the lock from when it was asked until `go`. */
  function waiting(ports: GraphPorts) {
    const [asked, turn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const graph = createGraph({
      ...ports,
      serialize: async (_did, work) => {
        asked.resolve();
        await turn.promise;
        return work();
      },
    });
    return { graph, asked: asked.promise, go: turn.resolve };
  }

  const decisions: [string, "follow" | "friend", (graph: Graph) => Promise<{ ok: boolean }>][] = [
    ["an approval", "friend", (graph) => graph.answer(A, B, true)],
    ["a no", "friend", (graph) => graph.answer(A, B, false)],
    ["a request", "friend", (graph) => graph.ask(A, B, "friend")],
    ["a follow", "follow", (graph) => graph.ask(A, B, "follow")],
  ];
  test.each(decisions)("%s asked for before a newer end leaves what that waits for", async (_name, kind, decide) => {
    const w = world(true, portable);
    if (kind === "friend") {
      await befriend(w);
      await w.graph.end(B, A, "friend");
      await w.graph.reconcile(A);
      await w.graph.ask(B, A, "friend");
    } else await w.graph.ask(A, B, "follow");
    const older = waiting(w.ports);
    const decided = decide(older.graph);
    await older.asked;
    await inConflict(w, kind);
    const waits = await left(w);
    expect(waits).toContainEqual([kind === "friend" ? "end_friendship" : "unfollow", "conflict"]);
    older.go();
    expect((await decided).ok).toBe(false);
    expect(await left(w)).toEqual(waits);
    await w.graph.reconcile(A);
    expect(listed(w, A, "friends")).toEqual([]);
  });

  /** B asked A anew after A's end of their friendship, which waits for A's word. */
  async function askedAnew() {
    const w = world(true, portable);
    await befriend(w);
    await inConflict(w, "friend");
    await w.graph.reconcile(B);
    await w.graph.ask(B, A, "friend");
    expect(await left(w)).toEqual(FRIEND_CONFLICT);
    return w;
  }

  test("a no leaves what the end waits for, and the person off the list", async () => {
    const w = await askedAnew();
    expect(await w.graph.answer(A, B, false)).toEqual({ ok: true, value: undefined });
    expect(await left(w)).toEqual(FRIEND_CONFLICT);
    await w.graph.reconcile(A);
    expect(listed(w, A, "friends")).toEqual([]);
  });

  test("an approval that fails leaves it, wherever it fails, and the next one is over with it", async () => {
    for (let at = 1; ; at += 1) {
      const w = await askedAnew();
      const { graph, writes } = failingAt(w, at);
      const approved = await graph.answer(A, B, true);
      if (!approved.ok) {
        expect(await left(w)).toEqual(FRIEND_CONFLICT);
        await w.graph.reconcile(A);
        expect(listed(w, A, "friends")).toEqual([]);
        // The request is still there for the member to answer again.
        expect(await w.graph.inbox(A)).toMatchObject({ ok: true, value: { requests: [{ did: B }] } });
        expect(await w.graph.answer(A, B, true)).toEqual({ ok: true, value: undefined });
      }
      expect(await left(w)).toEqual([]);
      await w.graph.reconcile(A);
      expect(listed(w, A, "friends")).toEqual([B]);
      if (writes() < at) break;
    }
  });

  /** Runs `check` on each world where A's yes to B failed at another of its writes. */
  async function afterEachFailure(begin: () => Promise<World>, check: (w: World) => Promise<void>) {
    let failed = 0;
    for (let at = 1; ; at += 1) {
      const w = await begin();
      const { graph, writes } = failingAt(w, at);
      const approved = await graph.answer(A, B, true);
      if (writes() < at) break;
      if (approved.ok) continue;
      failed += 1;
      await check(w);
    }
    expect(failed).toBeGreaterThan(2);
  }
  async function asked() {
    const w = world(true, portable);
    await w.graph.ask(B, A, "friend");
    return w;
  }
  const accepted = (w: World) =>
    [w.own.get(`${A} ${FRIEND} ${B}`), w.own.get(`${B} ${FRIEND} ${A}`)].filter(
      (record) => (record as { state?: string } | undefined)?.state === "accepted",
    );
  /** B is let in nowhere, now and after everybody's next visits, and the request is not there to be answered. */
  async function staysOut(w: World) {
    for (const visit of [A, B, A]) {
      expect(listed(w, A, "friends")).toEqual([]);
      expect(await w.graph.inbox(A)).toMatchObject({ ok: true, value: { requests: [] } });
      await w.graph.reconcile(visit);
    }
    expect(listed(w, A, "friends")).toEqual([]);
    expect(listed(w, B, "friends")).toEqual([]);
    expect(w.own.get(`${B} ${FRIEND} ${A}`)).not.toMatchObject({ state: "accepted" });
    expect([...w.own.keys()].filter((key) => key.startsWith(`${A} sh.unset.graph.delivery`))).toEqual([]);
  }

  /** A yes of A's to B that the graph job has to finish. */
  async function unfinished() {
    const w = await asked();
    const add = w.ports.members.add.bind(w.ports.members);
    w.ports.members.add = () => Promise.resolve(AWAY);
    expect((await createGraph(w.ports).answer(A, B, true)).ok).toBe(false);
    w.ports.members.add = add;
    return w;
  }

  test("a no takes back a yes that failed, wherever it failed", async () => {
    await afterEachFailure(asked, async (w) => {
      expect(await w.graph.answer(A, B, false)).toEqual({ ok: true, value: undefined });
      await staysOut(w);
      expect(accepted(w)).toEqual([]);
      expect(await left(w)).toEqual([]);
    });
  });

  test("the other person hears no more of a no than of any other, unless they may have heard the yes", async () => {
    /** What B, their app and unset's part for them can read: what is in their inbox, and what they were told. */
    const hears = (w: World) => [
      ...[...w.spaces]
        .filter(([key]) => key.startsWith(`${inboxOf(B)} `))
        .map(([key, value]) => [
          key.split(" ").slice(1, 3).join(" "),
          (value as { kind?: string; status?: string }).kind ?? (value as { status?: string }).status,
        ]),
      ...w.told,
    ];
    const quiet = await asked();
    expect((await quiet.graph.answer(A, B, false)).ok).toBe(true);
    await quiet.graph.reconcile(A);
    let [unheard, heard] = [0, 0];
    await afterEachFailure(asked, async (w) => {
      const mayHaveHeard = accepted(w).length > 0;
      expect((await w.graph.answer(A, B, false)).ok).toBe(true);
      await w.graph.reconcile(A);
      if (!mayHaveHeard) {
        unheard += 1;
        expect(hears(w)).toEqual(hears(quiet));
        // Nor does the member's own record of them, which unset reads for them, say that anything ended.
        expect(w.own.has(`${A} ${FRIEND} ${B}`)).toBe(false);
        return;
      }
      heard += 1;
      expect(w.own.get(`${A} ${FRIEND} ${B}`)).toMatchObject({ state: "ended" });
      expect(hears(w)).toContainEqual(
        portable ? [`${A} sh.unset.friendship.response`, "declined"] : [`${A} sh.unset.graph.notice`, "friend-ended"],
      );
    });
    expect([unheard > 0, heard > 0]).toEqual([true, true]);
  });

  test("a no after the other person's visit took up a yes that failed ends it for both", async () => {
    let tookUp = 0;
    await afterEachFailure(asked, async (w) => {
      await w.graph.reconcile(B);
      if (listed(w, B, "friends").length > 0) tookUp += 1;
      expect((await w.graph.answer(A, B, false)).ok).toBe(true);
      await w.graph.reconcile(B);
      await staysOut(w);
      expect(accepted(w)).toEqual([]);
    });
    expect(tookUp).toBeGreaterThan(0);
  });

  test("it leaves what an earlier end waits for, while that is there", async () => {
    await afterEachFailure(askedAnew, async (w) => {
      const elsewhere = () => (w.own.get(`${A} ${FRIEND} ${B}`) as { requestId?: string }).requestId === "elsewhere";
      const waits = elsewhere();
      expect(await w.graph.answer(A, B, false)).toEqual({ ok: true, value: undefined });
      expect(elsewhere()).toBe(waits);
      if (waits) expect(await left(w)).toEqual(FRIEND_CONFLICT);
      await staysOut(w);
      if (waits) expect(await left(w)).toEqual(FRIEND_CONFLICT);
      // They can ask again, and be let in then.
      await w.graph.end(B, A, "friend");
      await w.graph.ask(B, A, "friend");
      expect(await w.graph.answer(A, B, true)).toEqual({ ok: true, value: undefined });
      expect(listed(w, A, "friends")).toEqual([B]);
      expect(await left(w)).not.toContainEqual(["end_friendship", "conflict"]);
    });
  });

  test.each([
    ["a request", asked],
    ["a request after an end that waits", askedAnew],
  ])("with the member's server away the no to %s is kept, and finished when it is back", async (_what, begin) => {
    const check = async (w: World) => {
      const before = await left(w);
      const back = away(w);
      expect(await createGraph(w.ports).answer(A, B, false)).toEqual({ ok: true, value: { waiting: true } });
      expect(await left(w)).toEqual([["end_friendship", "pending"]]);
      back();
      expect(await w.graph.inbox(A)).toMatchObject({ ok: true, value: { requests: [] } });
      const other = w.own.get(`${A} ${FRIEND} ${B}`) as { requestId?: string } | undefined;
      await w.graph.reconcile(A);
      expect(await left(w)).toEqual(other?.requestId === "elsewhere" ? before : []);
      await staysOut(w);
    };
    await check(await begin());
    await afterEachFailure(begin, check);
  });

  test.each([
    ["a request", asked],
    ["a request after an end that waits", askedAnew],
  ])("a no to %s that fails itself is finished later, wherever it fails", async (_what, begin) => {
    let failed = 0;
    for (let at = 1; ; at += 1) {
      const w = await begin();
      const waits = (await left(w)).length > 0;
      const add = w.ports.members.add.bind(w.ports.members);
      w.ports.members.add = () => Promise.resolve(AWAY);
      await createGraph(w.ports).answer(A, B, true);
      w.ports.members.add = add;
      const { graph, writes } = failingAt(w, at);
      const said = await graph.answer(A, B, false);
      if (writes() < at) break;
      if (said.ok && said.value === undefined) continue;
      failed += 1;
      expect(said).toEqual({ ok: true, value: { waiting: true } });
      await w.graph.reconcile(A);
      await staysOut(w);
      expect(await left(w)).toEqual(waits ? FRIEND_CONFLICT : []);
    }
    expect(failed).toBeGreaterThan(2);
  });

  test("a no kept for later is over only once the friendship is, wherever finishing it fails", async () => {
    let failed = 0;
    for (let at = 1; ; at += 1) {
      const w = await unfinished();
      const back = away(w);
      expect((await createGraph(w.ports).answer(A, B, false)).ok).toBe(true);
      back();
      const { graph, writes } = failingAt(w, at);
      await graph.reconcile(A);
      if (writes() < at) break;
      failed += 1;
      if (accepted(w).length > 0) expect(await left(w)).toEqual([["end_friendship", "pending"]]);
      await w.graph.reconcile(A);
      await staysOut(w);
      expect(accepted(w)).toEqual([]);
    }
    expect(failed).toBeGreaterThan(2);
  });

  test("what they ask after a no is not answered by it, though an end still waits", async () => {
    const w = await askedAnew();
    const add = w.ports.members.add.bind(w.ports.members);
    w.ports.members.add = () => Promise.resolve(AWAY);
    const failing = createGraph(w.ports);
    expect((await failing.answer(A, B, true)).ok).toBe(false);
    expect((await failing.answer(A, B, false)).ok).toBe(true);
    await w.graph.end(B, A, "friend");
    await w.graph.ask(B, A, "friend");
    expect((await failing.answer(A, B, true)).ok).toBe(false);
    w.ports.members.add = add;
    const noted = w.own.get(`${A} sh.unset.graph.answer friend:${B}`);
    await w.graph.reconcile(A);
    expect(w.own.get(`${A} sh.unset.graph.answer friend:${B}`)).toEqual(noted);
    expect(await w.graph.inbox(A)).toMatchObject({ ok: true, value: { requests: [{ did: B }] } });
    expect(await w.graph.answer(A, B, true)).toEqual({ ok: true, value: undefined });
    expect(listed(w, A, "friends")).toEqual([B]);
  });

  test("a no that waited for its turn while a yes failed takes that back too", async () => {
    const w = await asked();
    const waits = waiting(w.ports);
    const no = waits.graph.answer(A, B, false);
    await waits.asked;
    // Its second write, so the request is not noted as answered yet.
    expect((await failingAt(w, 2).graph.answer(A, B, true)).ok).toBe(false);
    waits.go();
    expect(await no).toEqual({ ok: true, value: undefined });
    await staysOut(w);
  });

  test.each([
    ["holds the lock", false],
    ["has lost the lock", true],
  ])("a no while the graph job finishes the yes wins, wherever the job is, when that %s", async (_how, lost) => {
    let met = 0;
    for (let at = 1; ; at += 1) {
      const w = await unfinished();
      const [reached, goes] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      let turn: Promise<unknown> = Promise.resolve();
      // One after another, unless the job's lock is gone: then the member's server takes nothing more from it.
      const serialize: GraphPorts["serialize"] = (_did, work) => {
        const next = lost ? work() : turn.then(work, work);
        turn = next.catch(() => undefined);
        return next;
      };
      const job = counted(
        { ...w, ports: { ...w.ports, serialize } },
        at,
        async () => {
          reached.resolve();
          await goes.promise;
          return lost ? AWAY : undefined;
        },
        lost,
      );
      const visit = job.graph.reconcile(A);
      if ((await Promise.race([reached.promise.then(() => "met"), visit.then(() => "over")])) === "over") break;
      met += 1;
      const no = createGraph({ ...w.ports, serialize }).answer(A, B, false);
      if (lost) await no;
      else await Bun.sleep(1);
      goes.resolve();
      await visit;
      expect(await no).toEqual({ ok: true, value: undefined });
      await staysOut(w);
      expect(accepted(w)).toEqual([]);
      expect(await left(w)).toEqual([]);
    }
    expect(met).toBeGreaterThan(2);
  });

  test("a no leaves the member's own request to them, also when it was kept for later", async () => {
    const w = world(true, portable);
    await w.graph.ask(A, B, "friend");
    await w.graph.ask(B, A, "friend");
    const mine = w.own.get(`${A} ${FRIEND} ${B}`);
    const back = away(w);
    expect(await createGraph(w.ports).answer(A, B, false)).toEqual({ ok: true, value: { waiting: true } });
    back();
    await w.graph.reconcile(A);
    expect(w.own.get(`${A} ${FRIEND} ${B}`)).toEqual(mine);
    expect(await w.graph.inbox(A)).toMatchObject({ ok: true, value: { requests: [] } });
    expect(await left(w)).toEqual([]);
  });

  test("an approval that the graph job finishes by itself is not asked for again", async () => {
    const w = world(true, portable);
    await w.graph.ask(B, A, "friend");
    w.ports.members.add = () => Promise.resolve(AWAY);
    expect((await createGraph(w.ports).answer(A, B, true)).ok).toBe(false);
    expect(await createGraph(w.ports).inbox(A)).toMatchObject({ ok: true, value: { requests: [] } });
  });

  test("a follow that fails leaves what its end waits for, and one that works is over with it", async () => {
    const w = world(true, portable);
    await w.graph.ask(A, B, "follow");
    await inConflict(w, "follow");
    const waits = [["unfollow", "conflict"]];
    w.list(B, "sh.unset.space.followers").clear();
    const add = w.ports.members.add.bind(w.ports.members);
    w.ports.members.add = () => Promise.resolve(AWAY);
    const made = w.own.get(`${A} ${FOLLOW} ${B}`);
    expect((await createGraph(w.ports).ask(A, B, "follow")).ok).toBe(false);
    expect(await left(w)).toEqual(waits);
    expect(w.own.get(`${A} ${FOLLOW} ${B}`)).toEqual(made);
    w.ports.members.add = add;
    expect(await createGraph(w.ports).ask(A, B, "follow")).toEqual({ ok: true, value: "accepted" });
    expect(await left(w)).toEqual([]);
    expect(listed(w, B, "followers")).toEqual([A]);
  });

  test("a follow that is ended once more while it is noted as done is not said to be made", async () => {
    const w = world(true, portable);
    await w.graph.ask(A, B, "follow");
    await inConflict(w, "follow");
    const clear = w.ports.ended.clear.bind(w.ports.ended);
    let ended = false;
    const overtaken = createGraph({
      ...w.ports,
      ended: {
        ...w.ports.ended,
        clear: async (each) => {
          if (!ended) {
            ended = true;
            const { action, actor, other } = each;
            await w.ports.ended.begin({ actor, other, actions: [action], askedAt: `${DAY}T01:00:00.000Z` });
          }
          return clear(each);
        },
      },
    });
    expect((await overtaken.ask(A, B, "follow")).ok).toBe(false);
    expect(await left(w)).toEqual([["unfollow", "pending"]]);
  });

  test("an unblock that fails keeps chat closed once it is up again", async () => {
    const w = world(false, portable);
    await w.graph.block(A, B);
    w.chat.length = 0;
    const remove = w.ports.members.remove.bind(w.ports.members);
    w.ports.members.remove = () => Promise.resolve(AWAY);
    expect((await createGraph(w.ports).unblock(A, B)).ok).toBe(false);
    w.ports.members.remove = remove;
    await createGraph({
      ...w.ports,
      chat: (...said) => (w.chat.push(String(said[2])), Promise.resolve(true)),
    }).reconcile(A);
    expect(w.chat).toContain("true");
    expect(await left(w)).toEqual([]);
  });

  test("no id somebody gives a request ends the protection of an end that their server has still to hear of", async () => {
    const w = world(true, portable);
    const named = createGraph({ ...w.ports, newKey: () => "last" });
    await named.ask(B, A, "friend");
    await w.graph.answer(A, B, true);
    await w.graph.reconcile(B);
    const get = w.ports.own.get.bind(w.ports.own);
    w.ports.own.get = (did, ...at) => (did === B ? Promise.resolve(AWAY) : get(did, ...at));
    await createGraph(w.ports).end(A, B, "friend");
    await createGraph(w.ports).reconcile(A);
    expect(await left(w)).toEqual([["end_friendship", "settling"]]);
  });

  test("a date somebody gave a request decides nothing about what they ask after an unblock", async () => {
    const w = world(true, portable);
    const at = (time: string) => createGraph({ ...w.ports, now: () => `${DAY}T${time}.000Z` });
    // One lies in the inbox, dated far ahead, and their own record names another.
    const old = "sh.unset.graph.friendRequest";
    w.spaces.set(`${inboxOf(A)} ${B} ${old} self`, {
      $type: old,
      subject: A,
      requestId: "ahead",
      createdAt: "2099-01-01T00:00:00.000Z",
    });
    w.own.set(`${B} ${FRIEND} ${A}`, {
      $type: FRIEND,
      subject: A,
      state: "pending",
      requestId: "waits",
      createdAt: `${DAY}T00:00:00.000Z`,
    });
    await at("00:01:00").block(A, B);
    expect(await at("00:02:00").unblock(A, B)).toEqual({ ok: true, value: undefined });
    const requests = async (time: string) => {
      const inbox = await at(time).inbox(A);
      if (!inbox.ok) throw new Error(inbox.failure);
      return inbox.value.requests.length;
    };
    expect(await requests("00:03:00")).toBe(0);
    await at("00:04:00").end(B, A, "friend");
    w.spaces.delete(`${inboxOf(A)} ${B} ${old} self`);
    await at("00:05:00").ask(B, A, "friend");
    expect(await requests("00:06:00")).toBe(1);
    expect(await at("00:07:00").answer(A, B, true)).toEqual({ ok: true, value: undefined });
    expect(listed(w, A, "friends")).toEqual([B]);
  });

  test("what is asked after an unblock by a clock that is ahead is shown, where the request of before was not", async () => {
    const w = world(true, portable);
    const at = (time: string) => createGraph({ ...w.ports, now: () => `${DAY}T${time}.000Z` });
    await at("00:00:00").ask(B, A, "friend");
    await at("00:01:00").block(A, B);
    expect((await at("00:02:00").unblock(A, B)).ok).toBe(true);
    await at("00:30:00").end(B, A, "friend");
    await at("00:31:00").ask(B, A, "friend");
    const inbox = await at("00:03:00").inbox(A);
    expect(inbox.ok && inbox.value.requests.length).toBe(1);
  });

  /** One step that fails by itself, of all that asking for something may take. */
  const steps: [string, (ports: GraphPorts) => void][] = [
    [
      "the request cannot be left",
      (ports) => void Object.assign(ports.foreign, { create: () => AWAY, put: () => AWAY }),
    ],
    [
      "no list of theirs can be changed",
      (ports) => void Object.assign(ports.members, { add: () => AWAY, remove: () => AWAY }),
    ],
    [
      "no list of theirs can be reached",
      (ports) => void Object.assign(ports.members, { list: () => AWAY, add: () => AWAY, remove: () => AWAY }),
    ],
    ["no list of theirs can be read", (ports) => void Object.assign(ports.members, { list: () => AWAY })],
  ];
  describe.each(steps)("%s", (_step, fail) => {
    test.each([
      ["follow", "anyone", false],
      ["follow", "anyone", true],
      ["friend", "anyone", false],
      ["friend", "followers", true],
    ] as const)(
      "a %s is answered as anybody's when they are blocked (%s may ask, following: %p)",
      async (kind, may, follows) => {
        const answers = [];
        for (const end of ["removeFollower", "block"] as const) {
          const w = world(true, portable);
          w.own.set(`${A} sh.unset.preferences self`, { privacy: { friendRequests: may } });
          await w.graph.ask(B, A, "follow");
          expect((await w.graph[end](A, B)).ok).toBe(true);
          if (follows) await w.graph.ask(B, A, "follow");
          fail(w.ports);
          const graph = createGraph(w.ports);
          const first = await graph.ask(B, A, kind);
          answers.push([first, await graph.ask(B, A, kind), await graph.side(B, A, kind)]);
        }
        expect(answers[1]).toEqual(answers[0] ?? []);
      },
    );
  });
});
