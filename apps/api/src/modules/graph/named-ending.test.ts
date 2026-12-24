// Ending the friendship a page was drawn for. The page may be old: by the time it is pressed that friendship can be over
// and another one with the same person begun, which the member did not mean.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { A, B, inboxOf, underWay, world } from "./test-world.ts";
import { MEANT_PATIENCE_MS } from "./removals.ts";
import { FRIEND, NOTICE, type State } from "./types.ts";

type World = ReturnType<typeof world>;
type Sides = readonly (State | boolean)[];
const FRIENDS = "sh.unset.space.friends";
const CHANGED = { ok: false, failure: "friendship_changed" } as const;
const NOW = { ok: true, value: { waiting: false } } as const;
const BOTH: Sides = ["accepted", "accepted", true, true];
const NEITHER: Sides = ["none", "none", false, false];
const visits = async (w: World) => {
  for (const did of [A, B, A, B]) await w.graph.reconcile(did);
};
const other = (me: Did) => (me === A ? B : A);
const shown = async (w: World, me: Did) => {
  const read = await w.graph.relationship(me, other(me));
  if (!read.ok) throw new Error(read.failure);
  return read.value;
};
const sides = async (w: World): Promise<Sides> => [
  (await shown(w, A)).friend,
  (await shown(w, B)).friend,
  w.list(A, FRIENDS).has(B),
  w.list(B, FRIENDS).has(A),
];
const befriend = async (w: World) => {
  await w.graph.ask(B, A, "friend");
  await w.graph.answer(A, B, true);
  await visits(w);
  expect(await sides(w)).toEqual(BOTH);
};
/** The friendship `me`'s page shows, as the page sends it back. */
const named = async (w: World, me: Did): Promise<string> => {
  const { friendship } = await shown(w, me);
  expect(friendship).toBeString();
  return friendship as string;
};
/** The friendship the answer to a request names. */
const askedName = async (w: World, me: Did): Promise<string> => {
  const asked = await w.graph.ask(me, other(me), "friend");
  expect(asked).toMatchObject({ ok: true, value: { state: "pending", friendship: expect.any(String) as unknown } });
  return asked.ok ? String(asked.value.friendship) : "";
};
const notices = (w: World) => [...w.spaces.keys()].filter((key) => key.includes(` ${NOTICE} `)).sort();
const EITHER = [
  ["who accepted", A],
  ["who asked", B],
] as const;

describe.each(EITHER)("ended by the one %s", (_who, me) => {
  test("an old page does not end a newer friendship with the same person", async () => {
    const w = world();
    await befriend(w);
    const old = await named(w, me);
    await w.graph.end(other(me), me, "friend");
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
    await befriend(w);
    const before = notices(w);
    expect(await w.graph.end(me, other(me), "friend", old)).toEqual(CHANGED);
    expect(await w.ports.ended.between(A, B)).toEqual([]);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
    expect(notices(w)).toEqual(before);
    // The page as it is now does.
    expect(await w.graph.end(me, other(me), "friend", await named(w, me))).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  });

  test("the friendship it shows ends, and a second press of the same page changes nothing", async () => {
    const w = world();
    await befriend(w);
    const friendship = await named(w, me);
    expect(await w.graph.end(me, other(me), "friend", friendship)).toEqual(NOW);
    await visits(w);
    const before = notices(w);
    expect(await w.graph.end(me, other(me), "friend", friendship)).toEqual(NOW);
    expect([await sides(w), notices(w)]).toEqual([NEITHER, before]);
  });

  test("while the member's server is away it holds at once, and ends only what was named", async () => {
    for (const newer of [false, true]) {
      const w = world();
      await befriend(w);
      const friendship = await named(w, me);
      if (newer) {
        await w.graph.end(other(me), me, "friend");
        await visits(w);
        await befriend(w);
      }
      const get = w.ports.own.get.bind(w.ports.own);
      Object.assign(w.ports.own, { get: async () => ({ ok: false, failure: "pds_unreachable" }) });
      expect(await w.graph.end(me, other(me), "friend", friendship)).toEqual({ ok: true, value: { waiting: true } });
      expect(w.list(me, FRIENDS).has(other(me))).toBe(false);
      Object.assign(w.ports.own, { get });
      await visits(w);
      await visits(w);
      expect(await sides(w)).toEqual(newer ? BOTH : NEITHER);
      expect(await w.ports.ended.between(A, B)).toEqual([]);
    }
  });
});

test("an old page does not withdraw a newer request", async () => {
  const w = world();
  await w.graph.ask(A, B, "friend");
  const old = await named(w, A);
  expect(await w.graph.end(A, B, "friend", old)).toEqual(NOW);
  await w.graph.ask(A, B, "friend");
  expect(await w.graph.end(A, B, "friend", old)).toEqual(CHANGED);
  expect((await shown(w, A)).friend).toBe("pending");
  expect([...w.spaces.keys()].some((key) => key.startsWith(`${inboxOf(B)} ${A} sh.unset.graph.friendRequest`))).toBe(
    true,
  );
});

const mine = `${A} ${FRIEND} ${B}`;
type Port = Pick<World["ports"]["own"], "get" | "put">;
/** A's own friend record as `ways` have it, until the answer is called. */
const meanwhile = (w: World, ways: Partial<Port>) => {
  const { own } = w.ports;
  const usual: Port = { get: own.get.bind(own), put: own.put.bind(own) };
  const of = (did: Did, collection: string): Port =>
    collection === FRIEND && did === A ? { ...usual, ...ways } : usual;
  const between: Port = {
    get: (did, collection, rkey) => of(did, collection).get(did, collection, rkey),
    put: (did, collection, rkey, value) => of(did, collection).put(did, collection, rkey, value),
  };
  Object.assign(own, between);
  return () => void Object.assign(own, usual);
};
const away = async () => ({ ok: false, failure: "pds_unreachable" }) as const;
/** A ended the friendship `old` names, and A's yes to B's newer request is under way. */
const newerUnderWay = async (settling: boolean) => {
  const w = world();
  await befriend(w);
  const old = await named(w, A);
  await w.graph.end(A, B, "friend", old);
  if (settling) {
    w.own.set(`${B} ${FRIEND} ${A}`, { ...(w.own.get(`${B} ${FRIEND} ${A}`) as object), state: "ended" });
    expect(await w.ports.ended.between(A, B)).toMatchObject([{ state: "settling" }]);
  } else await visits(w);
  await w.graph.ask(B, A, "friend");
  const back = meanwhile(w, { put: away });
  await w.graph.answer(A, B, true);
  back();
  expect(underWay(w.own, A)).toHaveLength(1);
  return { w, old };
};

describe.each([false, true])("an old page, and a yes to a newer request under way (settling: %s)", (settling) => {
  test("it is left alone", async () => {
    const { w, old } = await newerUnderWay(settling);
    expect(await w.graph.end(A, B, "friend", old)).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
  });

  test("also where the member's own record is gone", async () => {
    const { w, old } = await newerUnderWay(settling);
    w.own.delete(mine);
    expect(await w.graph.end(A, B, "friend", old)).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
  });

  test("also where that record comes too late, or not at first", async () => {
    for (const gone of [false, true]) {
      const { w, old } = await newerUnderWay(settling);
      if (gone) w.own.delete(mine);
      let reads = 0;
      const slow = w.ports.own.get.bind(w.ports.own);
      const back = meanwhile(w, {
        get: async (...asked) => {
          if (reads++ === 0) await Bun.sleep(MEANT_PATIENCE_MS + 50);
          return slow(...asked);
        },
      });
      expect(await w.graph.end(A, B, "friend", old)).toEqual(NOW);
      back();
      await visits(w);
      expect(await sides(w)).toEqual(BOTH);
    }
  }, 15_000);

  test("also when it is pressed again after a first press that could not read", async () => {
    const { w, old } = await newerUnderWay(settling);
    const back = meanwhile(w, { get: away });
    await w.graph.end(A, B, "friend", old);
    back();
    expect(await w.graph.end(A, B, "friend", old)).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
  });
});

test("a yes to the very friendship the page shows is taken back where the record is gone", async () => {
  const w = world();
  await w.graph.ask(B, A, "friend");
  const id = String((w.own.get(`${B} ${FRIEND} ${A}`) as { requestId: string }).requestId);
  const back = meanwhile(w, { put: away });
  await w.graph.answer(A, B, true);
  back();
  expect(underWay(w.own, A)).toHaveLength(1);
  expect(await w.graph.end(A, B, "friend", `theirs:${id}`)).toMatchObject({ ok: true });
  await visits(w);
  expect(await sides(w)).toEqual(NEITHER);
});

test("while the request it shows still waits, the yes to one that crossed it goes too, also after a try cut off", async () => {
  const w = world();
  await w.graph.ask(B, A, "friend");
  await w.graph.ask(A, B, "friend");
  const page = await named(w, A);
  const id = page.split(":").at(-1);
  const unwritten = meanwhile(w, { put: away });
  await w.graph.answer(A, B, true);
  unwritten();
  const [yes = ""] = underWay(w.own, A);
  expect((w.own.get(yes) as { requestId: string }).requestId).not.toBe(id);
  const unread = meanwhile(w, { get: away });
  await w.graph.end(A, B, "friend", page);
  unread();
  const write = w.ports.own.put.bind(w.ports.own);
  let refused = 0;
  // The end of the other one is refused once.
  const cut: Port["put"] = async (did, collection, rkey, value) => {
    const { kind, requestId } = value as { kind?: string; requestId?: string };
    return kind === "friend-ended" && requestId !== id && refused++ === 0
      ? away()
      : write(did, collection, rkey, value);
  };
  Object.assign(w.ports.own, { put: cut });
  await visits(w);
  await visits(w);
  expect(refused).toBeGreaterThan(1);
  expect(await sides(w)).toEqual(NEITHER);
});

test("the friendship it shows ends for the other person too where the member's own record is gone", async () => {
  const w = world();
  await befriend(w);
  const friendship = await named(w, A);
  w.own.delete(mine);
  expect(await w.graph.end(A, B, "friend", friendship)).toEqual(NOW);
  await visits(w);
  expect(await sides(w)).toEqual(NEITHER);
  expect(await w.ports.ended.between(A, B)).toEqual([]);
});

describe("the page right after a request, which shows it from the answer to that press", () => {
  test("the answer names the request as the relationship does: a new one, asked again, and after an ended one", async () => {
    const w = world();
    const names = new Set<string>();
    for (const again of [false, true, false]) {
      if (names.size > 0 && !again) await w.graph.end(A, B, "friend");
      const friendship = await askedName(w, A);
      expect(friendship).toBe(await named(w, A));
      expect(friendship).toStartWith("mine:");
      names.add(friendship);
    }
    expect(names.size).toBe(2);
    await w.graph.answer(B, A, true);
    await visits(w);
    expect(await w.graph.ask(A, B, "friend")).toEqual({
      ok: true,
      value: { state: "accepted", friendship: await named(w, A) },
    });
  });

  test("left open while another tab makes a different friendship, it ends nothing", async () => {
    const w = world();
    const old = await askedName(w, A);
    await w.graph.end(A, B, "friend");
    await befriend(w);
    // The key alone, no writer, and what is no name.
    for (const friendship of [old, old.slice("mine:".length), "unread"])
      expect(await w.graph.end(A, B, "friend", friendship)).toEqual(CHANGED);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
  });
});

describe("a name alone does not take the place of an ending that is not finished", () => {
  /** A ended a friendship while A's server took nothing, so that ending is still to be finished. */
  const unfinished = async (w: World, name?: string) => {
    const back = meanwhile(w, { get: away });
    expect(await w.graph.end(A, B, "friend", name)).toEqual({ ok: true, value: { waiting: true } });
    return back;
  };

  test("one that names none still ends whichever there was", async () => {
    const w = world();
    await befriend(w);
    const old = await named(w, A);
    await w.graph.end(A, B, "friend");
    await visits(w);
    await befriend(w);
    const back = await unfinished(w);
    const [before] = await w.ports.ended.between(A, B);
    expect(await w.graph.end(A, B, "friend", old)).toEqual({ ok: true, value: { waiting: true } });
    expect(await w.ports.ended.between(A, B)).toEqual(before === undefined ? [] : [before]);
    back();
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  });

  test("one that read its record keeps it", async () => {
    const w = world();
    await befriend(w);
    const old = await named(w, A);
    await w.graph.end(A, B, "friend");
    await visits(w);
    await befriend(w);
    const remove = w.ports.members.remove.bind(w.ports.members);
    Object.assign(w.ports.members, { remove: away });
    const now = await named(w, A);
    await w.graph.end(A, B, "friend", now);
    const back = meanwhile(w, { get: away });
    expect(await w.graph.end(A, B, "friend", old)).toEqual({ ok: true, value: { waiting: true } });
    expect(await w.ports.ended.between(A, B)).toMatchObject([{ record: { id: now.split(":").at(-1) } }]);
    back();
    Object.assign(w.ports.members, { remove });
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  });

  test("a no to a request stays one, and says nothing of another friendship", async () => {
    const w = world();
    await w.graph.ask(B, A, "friend");
    const id = String((w.own.get(`${B} ${FRIEND} ${A}`) as { requestId: string }).requestId);
    const unwritten = meanwhile(w, { put: away });
    await w.graph.answer(A, B, true);
    unwritten();
    const back = meanwhile(w, { get: away });
    await w.graph.answer(A, B, false);
    const before = await w.ports.ended.between(A, B);
    expect(before).toMatchObject([{ record: { id, declined: true } }]);
    expect(await w.graph.end(A, B, "friend", "theirs:another")).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(await w.graph.end(A, B, "friend", `theirs:${id}`)).toEqual({ ok: true, value: { waiting: true } });
    expect(await w.ports.ended.between(A, B)).toEqual(before);
    back();
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  });

  test("of two names that nobody can check, the second is not taken, and the first holds", async () => {
    const w = world();
    await befriend(w);
    const old = await named(w, A);
    await w.graph.end(A, B, "friend");
    await visits(w);
    await befriend(w);
    const back = await unfinished(w, await named(w, A));
    expect(await w.graph.end(A, B, "friend", old)).toEqual({ ok: false, failure: "pds_unreachable" });
    back();
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  });
});

test("a second press goes on with an ending that is not finished", async () => {
  const w = world();
  await befriend(w);
  const friendship = await named(w, A);
  const remove = w.ports.members.remove.bind(w.ports.members);
  Object.assign(w.ports.members, { remove: async () => ({ ok: false, failure: "pds_unreachable" }) });
  const WAITING = { ok: true, value: { waiting: true } } as const;
  expect(await w.graph.end(A, B, "friend", friendship)).toEqual(WAITING);
  const mine = w.own.get(`${A} ${FRIEND} ${B}`) as object;
  w.own.set(`${A} ${FRIEND} ${B}`, { ...mine, state: "ended" });
  expect(await w.graph.end(A, B, "friend", friendship)).toEqual(WAITING);
  Object.assign(w.ports.members, { remove });
  expect(await w.graph.end(A, B, "friend", friendship)).toEqual(NOW);
  expect(w.list(A, FRIENDS).has(B)).toBe(false);
  expect(await w.ports.ended.between(A, B)).toMatchObject([{ state: "settling" }]);
});

describe("where the records do not say whose request it was", () => {
  /** Two that crossed, in the records of which neither says which is whose. */
  const pair = async () => {
    const w = world();
    await w.graph.ask(A, B, "friend");
    await w.graph.ask(B, A, "friend");
    await w.graph.answer(A, B, true);
    await visits(w);
    return w;
  };

  test("the page says just that, and ends it by either key", async () => {
    for (const by of ["requestId", "peerRequestId"] as const) {
      const w = await pair();
      const record = w.own.get(mine) as Record<string, unknown>;
      expect(record["peerRequestId"]).not.toBe(record["requestId"]);
      expect(await named(w, A)).toBe(`unsaid:${String(record["requestId"])}`);
      expect(await w.graph.end(A, B, "friend", String(record[by]))).toEqual(CHANGED);
      expect(await w.graph.end(A, B, "friend", `unsaid:${String(record[by])}`)).toEqual(NOW);
      await visits(w);
      expect(await sides(w)).toEqual(NEITHER);
    }
  });

  test("such a page ends none that says whose it was", async () => {
    const w = world();
    await befriend(w);
    const key = (await named(w, A)).split(":").at(-1);
    for (const slow of [false, true]) {
      const back = slow ? meanwhile(w, { get: away }) : () => undefined;
      const pressed = await w.graph.end(A, B, "friend", `unsaid:${key}`);
      expect(pressed).toEqual(slow ? { ok: true, value: { waiting: true } } : CHANGED);
      back();
      await visits(w);
      expect(await sides(w)).toEqual(BOTH);
    }
  });

  test("a record without an ID is named as one, and that page ends no friendship that has one", async () => {
    const w = world();
    await befriend(w);
    const now = await named(w, A);
    const whole = w.own.get(mine) as Record<string, unknown>;
    const { requestId: _id, peerRequestId: _peer, ...oldest } = whole;
    w.own.set(mine, oldest);
    const page = await named(w, A);
    expect(page).toBe("unsaid:");
    expect(await w.graph.end(A, B, "friend", now)).toEqual(CHANGED);
    w.own.set(mine, whole);
    expect(await w.graph.end(A, B, "friend", page)).toEqual(CHANGED);
    w.own.set(mine, oldest);
    expect(await w.graph.end(A, B, "friend", page)).toMatchObject({ ok: true });
    expect((await shown(w, A)).friend).toBe("none");
  });
});

test("a page that names none ends what there is, as before, and none is named where there is none", async () => {
  const w = world();
  await befriend(w);
  expect(await w.graph.end(A, B, "friend")).toEqual(NOW);
  await visits(w);
  expect(await sides(w)).toEqual(NEITHER);
  expect(await shown(w, A)).not.toHaveProperty("friendship");
});

describe("a later request of theirs under the key of one of the member's own", () => {
  const FRIEND_REQUEST = "sh.unset.graph.friendRequest";
  /** B asks A back under `key`, which another app of theirs read in A's request. */
  const askBack = async (w: World, key: string) => {
    expect(await w.graph.ask(B, A, "friend")).toMatchObject({ ok: true });
    const at = `${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`;
    w.spaces.set(at, { ...(w.spaces.get(at) as object), requestId: key });
    const own = `${B} ${FRIEND} ${A}`;
    w.own.set(own, { ...(w.own.get(own) as object), requestId: key });
  };
  const keyIn = (w: World) => String((w.own.get(mine) as { requestId: string }).requestId);
  /** B said no to two requests of A's, and then asks under the key of the first. `old`: what A's page of that one sends. */
  const reused = async () => {
    const w = world();
    await w.graph.ask(A, B, "friend");
    const [old, key] = [await named(w, A), keyIn(w)];
    await w.graph.answer(B, A, false);
    await visits(w);
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, false);
    await visits(w);
    await askBack(w, key);
    return { w, old, key };
  };
  const friends = async () => {
    const made = await reused();
    expect(await made.w.graph.answer(A, B, true)).toMatchObject({ ok: true });
    await visits(made.w);
    expect(await sides(made.w)).toEqual(BOTH);
    return made;
  };

  test("an old page that takes back the member's own ends nothing of it", async () => {
    const { w, old } = await friends();
    expect(await w.graph.end(A, B, "friend", old)).toEqual(CHANGED);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
    const now = await named(w, A);
    expect(now).not.toBe(old);
    expect(await w.graph.end(A, B, "friend", now)).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  });

  test("nor does it once the server it could not ask answers", async () => {
    const { w, old } = await friends();
    const back = meanwhile(w, { get: away });
    expect(await w.graph.end(A, B, "friend", old)).toEqual({ ok: true, value: { waiting: true } });
    back();
    await visits(w);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
    expect(await w.ports.ended.between(A, B)).toEqual([]);
  });

  test("nor where the member's own record is gone, for either of them", async () => {
    const { w, old } = await friends();
    const theirs = w.own.get(`${B} ${FRIEND} ${A}`);
    w.own.delete(mine);
    expect(await w.graph.end(A, B, "friend", old)).toEqual(NOW);
    await visits(w);
    expect(w.own.get(`${B} ${FRIEND} ${A}`)).toEqual(theirs);
  });

  test("nor does it take back a yes to it that is under way, whether the record is there or gone", async () => {
    for (const gone of [false, true]) {
      const { w, old } = await reused();
      const back = meanwhile(w, { put: away });
      await w.graph.answer(A, B, true);
      back();
      expect(underWay(w.own, A)).toHaveLength(1);
      if (gone) w.own.delete(mine);
      expect(await w.graph.end(A, B, "friend", old)).toEqual(gone ? NOW : CHANGED);
      expect(underWay(w.own, A)).toHaveLength(1);
      await visits(w);
      expect(await sides(w)).toEqual(BOTH);
    }
  });

  test("of the two names, one that waits says nothing of the other", async () => {
    const { w, old } = await friends();
    const now = await named(w, A);
    const back = meanwhile(w, { get: away });
    await w.graph.end(A, B, "friend", old);
    expect(await w.graph.end(A, B, "friend", now)).toEqual({ ok: false, failure: "pds_unreachable" });
    back();
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
  });

  test("nor is a no to theirs, that waits, one to the member's own", async () => {
    const { w, old, key } = await reused();
    const unwritten = meanwhile(w, { put: away });
    await w.graph.answer(A, B, true);
    unwritten();
    const back = meanwhile(w, { get: away });
    await w.graph.answer(A, B, false);
    expect(await w.ports.ended.between(A, B)).toMatchObject([{ record: { at: "", id: key, declined: true } }]);
    expect(await w.graph.end(A, B, "friend", old)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(await w.graph.end(A, B, "friend", `theirs:${key}`)).toEqual({ ok: true, value: { waiting: true } });
    back();
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  });

  test("the key alone, as an old form has it, ends nothing: not at once, not after a retry, and not where the record is gone", async () => {
    for (const how of ["at once", "slow", "gone"]) {
      const { w, key } = await friends();
      const theirs = w.own.get(`${B} ${FRIEND} ${A}`);
      if (how === "gone") w.own.delete(mine);
      const back = how === "slow" ? meanwhile(w, { get: away }) : () => undefined;
      expect(await w.graph.end(A, B, "friend", key)).toEqual(CHANGED);
      expect(await w.ports.ended.between(A, B)).toEqual([]);
      back();
      await visits(w);
      expect(w.own.get(`${B} ${FRIEND} ${A}`)).toEqual(theirs);
      if (how !== "gone") expect(await sides(w)).toEqual(BOTH);
    }
  });
});

test("a request that was accepted meanwhile is still the one its page takes back", async () => {
  for (const portable of [false, true]) {
    const w = world(true, portable);
    await w.graph.ask(A, B, "friend");
    const asked = await named(w, A);
    await w.graph.answer(B, A, true);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
    expect(await w.graph.end(A, B, "friend", asked)).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  }
});

test("of two requests that crossed under two keys, the page of either's own ends the friendship where it is known whose they are", async () => {
  const w = world(true, true);
  await w.graph.ask(A, B, "friend");
  await w.graph.ask(B, A, "friend");
  const pages = [await named(w, A), await named(w, B)] as const;
  for (const [me, page] of [
    [A, pages[0]],
    [B, pages[1]],
  ] as const) {
    const each = world(true, true);
    await each.graph.ask(A, B, "friend");
    await each.graph.ask(B, A, "friend");
    await each.graph.answer(A, B, true);
    await visits(each);
    expect(await sides(each)).toEqual(BOTH);
    expect(await each.graph.end(me, other(me), "friend", page)).toEqual(NOW);
    await visits(each);
    expect(await sides(each)).toEqual(NEITHER);
  }
});

test("where the records do not say which of two that crossed is whose, a page from before the yes ends nothing", async () => {
  const w = world();
  await w.graph.ask(A, B, "friend");
  await w.graph.ask(B, A, "friend");
  const pages = [await named(w, A), await named(w, B)] as const;
  await w.graph.answer(A, B, true);
  await visits(w);
  expect(await w.graph.end(A, B, "friend", pages[0])).toEqual(CHANGED);
  expect(await w.graph.end(B, A, "friend", pages[1])).toEqual(CHANGED);
  expect(await sides(w)).toEqual(BOTH);
  expect(await w.graph.end(A, B, "friend", await named(w, A))).toEqual(NOW);
  await visits(w);
  expect(await sides(w)).toEqual(NEITHER);
});
