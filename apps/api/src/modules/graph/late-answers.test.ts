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
  (await w.ports.ended.between(A, B)).map(({ action, ...row }) => [action, "state" in row && row.state]);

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
      let writes = 0;
      const failing = <T extends object>(port: T, names: readonly string[]): T =>
        Object.fromEntries(
          Object.entries(port).map(([name, call]) => [
            name,
            (...args: unknown[]) =>
              names.includes(name) && ++writes === at
                ? Promise.resolve(AWAY)
                : (call as (...given: unknown[]) => unknown)(...args),
          ]),
        ) as T;
      const graph = createGraph({
        ...w.ports,
        own: failing(w.ports.own, ["put", "remove"]),
        members: failing(w.ports.members, ["add"]),
      });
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
      if (writes < at) break;
    }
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
