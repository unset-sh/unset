// Two people who ask each other: however they become friends, no request is left between them, and no answer to one says
// that it did what it did not.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createGraph } from "./graph.ts";
import { A, B, inboxOf, world } from "./test-world.ts";

const FRIENDS = "sh.unset.space.friends";
type World = ReturnType<typeof world>;
const visits = async (w: World) => {
  for (const who of [A, B, A, B]) await w.graph.reconcile(who);
};
const asking = async (w: World, one: Did): Promise<unknown> => {
  const inbox = await w.graph.inbox(one);
  return inbox.ok ? inbox.value.requests.map(({ did }) => did) : inbox.failure;
};
const friends = (w: World) => [A, B].map((who) => [...w.list(who, FRIENDS)]);
const BOTH = [[B], [A]];
const NEITHER = [[], []];

describe.each([
  ["the records of before", false],
  ["the records other apps read", true],
])("two requests that crossed, in %s", (_form, portable) => {
  /** Each has asked the other; whose request came first decides the friendship's id, so either is tried. */
  const crossed = async (first: Did) => {
    const w = world(true, portable);
    const second = first === A ? B : A;
    await w.graph.ask(first, second, "friend");
    await w.graph.ask(second, first, "friend");
    return w;
  };

  /** A request of A's that reaches B's inbox only now, made at `createdAt`. */
  const late = (w: World, createdAt = "2026-12-01T00:00:00Z") =>
    portable
      ? w.spaces.set(`${inboxOf(B)} ${A} sh.unset.friendship.request late`, { createdAt })
      : w.spaces.set(`${inboxOf(B)} ${A} sh.unset.graph.friendRequest self`, {
          createdAt,
          subject: B,
          requestId: "late",
        });

  describe.each([
    ["the one who answers", A],
    ["the other", B],
  ])("%s asked first", (_who, first) => {
    test("one yes leaves no request in either inbox", async () => {
      const w = await crossed(first);
      expect(await w.graph.answer(A, B, true)).toMatchObject({ ok: true });
      await visits(w);
      expect(friends(w)).toEqual(BOTH);
      expect([await asking(w, A), await asking(w, B)]).toEqual([[], []]);
    });

    test("nor do two in the same moment", async () => {
      const w = await crossed(first);
      const said = await Promise.all([w.graph.answer(A, B, true), w.graph.answer(B, A, true)]);
      expect(said.map(({ ok }) => ok)).toEqual([true, true]);
      await visits(w);
      expect(friends(w)).toEqual(BOTH);
      expect([await asking(w, A), await asking(w, B)]).toEqual([[], []]);
    });

    test("it is not there again once the friendship is over", async () => {
      for (const ender of [A, B]) {
        const w = await crossed(first);
        await w.graph.answer(A, B, true);
        await visits(w);
        await w.graph.end(ender, ender === A ? B : A, "friend");
        await visits(w);
        expect(friends(w)).toEqual(NEITHER);
        expect([await asking(w, A), await asking(w, B)]).toEqual([[], []]);
      }
    });

    test("a no after the other's yes says that they are friends, and ends nothing", async () => {
      for (const seen of [true, false]) {
        const w = await crossed(first);
        await w.graph.answer(A, B, true);
        // The page was drawn before the yes, or their own visit has already heard of it.
        if (seen) await w.graph.reconcile(B);
        expect(await w.graph.answer(B, A, false)).toEqual({ ok: false, failure: "already_friends" });
        await visits(w);
        expect(friends(w)).toEqual(BOTH);
        expect([await asking(w, A), await asking(w, B)]).toEqual([[], []]);
      }
    });

    test("a yes and a no in the same moment leave both with the same, and the no's answer is true", async () => {
      for (const order of ["yes first", "no first", "together"]) {
        const w = await crossed(first);
        const yes = () => w.graph.answer(A, B, true);
        const no = () => w.graph.answer(B, A, false);
        const said =
          order === "together"
            ? (await Promise.all([yes(), no()]))[1]
            : order === "yes first"
              ? (await yes(), await no())
              : await no().then(async (answer) => (await yes(), answer));
        await visits(w);
        const now = friends(w);
        expect({ order, both: now }).toEqual({ order, both: now[0]?.length === 0 ? NEITHER : BOTH });
        if (!said.ok) expect([order, said.failure, now]).toEqual([order, "already_friends", BOTH]);
        expect([await asking(w, A), await asking(w, B)]).toEqual([[], []]);
      }
    });
  });

  test("nor is anybody let in while the yes that was said beside a no cannot be taken back yet", async () => {
    const w = await crossed(A);
    const [, no] = await Promise.all([w.graph.answer(A, B, true), w.graph.answer(B, A, false)]);
    expect(no).toEqual({ ok: true, value: undefined });
    // What A says to B's request finds no server for a while.
    const asked = [...w.spaces.keys()].flatMap((key) =>
      key.startsWith(`${inboxOf(A)} ${B} `) ? [key.split(" ")[3]] : [],
    );
    for (const key of asked) w.refused.add(String(key));
    await w.graph.reconcile(A);
    if (portable) expect(friends(w)[0]).toEqual([]);
    w.refused.clear();
    await visits(w);
    const now = friends(w);
    expect(now).toEqual(now[0]?.length === 0 ? NEITHER : BOTH);
  });

  test("a request that lands after the friendship stands goes away by itself", async () => {
    const w = world(true, portable);
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, true);
    await visits(w);
    late(w);
    expect(await asking(w, B)).toEqual([]);
    expect(await w.graph.answer(B, A, false)).toEqual({ ok: false, failure: "already_friends" });
    await visits(w);
    expect(friends(w)).toEqual(BOTH);
  });

  test("a press from an old page after the member's own yes says that they are friends", async () => {
    const w = world(true, portable);
    await w.graph.ask(A, B, "friend");
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: true });
    expect(await w.graph.answer(B, A, false)).toEqual({ ok: false, failure: "already_friends" });
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: true });
    await visits(w);
    expect(friends(w)).toEqual(BOTH);
  });

  test("a no to a friend says so while the friend's server is away", async () => {
    const w = await crossed(A);
    await w.graph.answer(A, B, true);
    await visits(w);
    const away = () => Promise.resolve({ ok: false as const, reason: "unavailable" as const });
    const graph = createGraph({ ...w.ports, reader: { ...w.ports.reader, read: away, list: away } });
    expect(await graph.answer(B, A, false)).toEqual({ ok: false, failure: "already_friends" });
    await visits(w);
    expect(friends(w)).toEqual(BOTH);
  });

  test("a request that lands late is not there again once the friendship is over, nor is its notification", async () => {
    const w = world(true, portable);
    await w.graph.ask(B, A, "friend");
    await w.graph.answer(A, B, true);
    await visits(w);
    late(w);
    w.told.push(`friend_request ${A} -> ${B}`);
    expect(await asking(w, B)).toEqual([]);
    expect(w.told).not.toContain(`friend_request ${A} -> ${B}`);
    await w.graph.end(B, A, "friend");
    await visits(w);
    expect([await asking(w, B), friends(w)]).toEqual([[], NEITHER]);
  });

  test("one made since, by somebody whose own side lost the friendship, is there to be accepted", async () => {
    const w = world(true, portable);
    await w.graph.ask(B, A, "friend");
    await w.graph.answer(A, B, true);
    await visits(w);
    w.own.delete(`${A} sh.unset.graph.friend ${B}`);
    late(w, "2026-12-02T00:00:59Z");
    expect(await asking(w, B)).toEqual([A]);
  });

  test("with a friendship the other has ended, a new request of theirs is shown and can be declined", async () => {
    const w = world(true, portable);
    await w.graph.ask(A, B, "friend");
    await w.graph.answer(B, A, true);
    await visits(w);
    await w.graph.end(A, B, "friend");
    await w.graph.ask(A, B, "friend");
    expect(await asking(w, B)).toEqual([A]);
    expect(await w.graph.answer(B, A, false)).toEqual({ ok: true, value: undefined });
    await visits(w);
    expect(friends(w)).toEqual(NEITHER);
  });
});
