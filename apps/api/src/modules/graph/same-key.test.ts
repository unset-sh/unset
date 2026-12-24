// Two requests that crossed under one key. A key is only the writer's own (https://atproto.com/specs/tid), and whoever
// was asked can read it and take it for a request back. So a request is told apart by its whole address, and where only the
// key is known, nobody is let in by it.
import { describe, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import type { Did } from "../../shared/identity/index.ts";
import { isAsSent, requestRef } from "./handshake.ts";
import { A, B, inboxOf, world as anyWorld } from "./test-world.ts";
import { field } from "./types.ts";

const REQUEST = "sh.unset.friendship.request";
const RESPONSE = "sh.unset.friendship.response";
const FRIEND = "sh.unset.graph.friend";
const FRIENDS = "sh.unset.space.friends";
const BACK = { $type: REQUEST, createdAt: "2026-12-01T00:00:00.000Z" };

type World = ReturnType<typeof anyWorld>;
const visit = async (w: World, ...who: Did[]) => {
  for (const did of who) expect(await w.graph.reconcile(did)).toMatchObject({ ok: true });
};
const keyFrom = (w: World, from: Did, to: Did) => {
  const at = `${inboxOf(to)} ${from} ${REQUEST} `;
  const [key] = [...w.spaces.keys()].flatMap((each) => (each.startsWith(at) ? [each.slice(at.length)] : []));
  return key as string;
};
const request = (w: World, from: Did, to: Did, key: string) =>
  w.spaces.get(`${inboxOf(to)} ${from} ${REQUEST} ${key}`) as object;
/** What `from` left in `to`'s inbox under `key`: whose request it is about, and what it says. */
const said = (w: World, from: Did, to: Did, key: string) => {
  const response = w.spaces.get(`${inboxOf(to)} ${from} ${RESPONSE} ${key}`);
  const uri = String(field(field(response, "request"), "uri"));
  return response === undefined
    ? null
    : `${String(field(response, "status"))} ${uri.includes(`/${A}/${REQUEST}/`) ? "A" : "B"}'s`;
};
/** `from` answers a request of `asker`'s with another app, in the one place there is for that key. */
const answers = async (w: World, from: Did, to: Did, asker: Did, status: "accepted" | "declined", key: string) => {
  const asked = asker === A ? B : A;
  w.spaces.set(`${inboxOf(to)} ${from} ${RESPONSE} ${key}`, {
    $type: RESPONSE,
    request: {
      uri: `${inboxOf(asked)}/${asker}/${REQUEST}/${key}`,
      cid: await recordCid(request(w, asker, asked, key)),
    },
    status,
    createdAt: "2026-12-03T00:00:00.000Z",
  });
};
const sides = async (w: World) =>
  Promise.all(
    [A, B].map(async (me) => {
      const other = me === A ? B : A;
      const side = await w.graph.side(me, other, "friend");
      return `${side.ok ? side.value : side.failure}${w.list(me, FRIENDS).has(other) ? ", listed" : ""}`;
    }),
  );
const FRIENDLY = ["accepted, listed", "accepted, listed"];

/** A asked B, and B asks back under the same key, with another app. */
const crossed = async () => {
  const w = anyWorld(true, true);
  expect(await w.graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
  const key = keyFrom(w, A, B);
  const back = () => w.spaces.set(`${inboxOf(A)} ${B} ${REQUEST} ${key}`, BACK);
  return { w, key, back };
};

describe("two requests under one key", () => {
  test("a yes says whose request it is to, and to that one alone", async () => {
    const { w, key, back } = await crossed();
    back();
    expect(await w.graph.answer(A, B, true)).toMatchObject({ ok: true });
    expect(said(w, A, B, key)).toBe("accepted B's");
  });

  test("whoever asked cannot say yes to themselves", async () => {
    const { w, key, back } = await crossed();
    back();
    await answers(w, B, A, B, "accepted", key);
    await visit(w, A, A);
    expect((await sides(w))[0]).toBe("pending");
  });

  test("a yes that names the one by its address and the other by its version is none", async () => {
    const { w, key, back } = await crossed();
    back();
    await answers(w, B, A, A, "accepted", key);
    const at = `${inboxOf(A)} ${B} ${RESPONSE} ${key}`;
    const response = w.spaces.get(at) as { request: object };
    w.spaces.set(at, { ...response, request: { ...response.request, cid: await recordCid(BACK) } });
    await visit(w, A, A);
    expect((await sides(w))[0]).toBe("pending");
  });

  test("a no to the one leaves the other as it was", async () => {
    const { w, key, back } = await crossed();
    back();
    expect(await w.graph.answer(A, B, false)).toMatchObject({ ok: true });
    await visit(w, A, A);
    expect([said(w, A, B, key), (await sides(w))[0]]).toEqual(["declined B's", "pending"]);
  });

  test("whoever takes their own request back does not decline the other's", async () => {
    const { w, key, back } = await crossed();
    back();
    await answers(w, B, A, B, "declined", key);
    await visit(w, A, A);
    expect((await sides(w))[0]).toBe("pending");
  });

  test.each(["accepted", "declined"] as const)(
    "a withdrawal that a later answer, %s, took the place of lets nobody in",
    async (later) => {
      const { w, key, back } = await crossed();
      back();
      await answers(w, B, A, A, "accepted", key);
      // A took their own request back with another app, and then answered B's there.
      await answers(w, A, B, B, later, key);
      await visit(w, A, A);
      expect((await sides(w))[0]).toBe("pending");
    },
  );

  test("a yes never takes the place of a no that was said under its key", async () => {
    const { w, key, back } = await crossed();
    expect(await w.graph.end(A, B, "friend")).toMatchObject({ ok: true });
    await visit(w, A);
    expect(said(w, A, B, key)).toBe("declined A's");
    back();
    // Asked anew, the first request is not what A's record is about any more.
    expect(await w.graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    await w.graph.answer(A, B, true);
    await visit(w, A, B, A);
    expect([said(w, A, B, key), (await sides(w))[0]]).toEqual(["declined A's", "pending"]);
  });

  test("a no to a request that came under the key of a friendship does not end that", async () => {
    const { w, key, back } = await crossed();
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: true });
    await visit(w, A, B);
    expect(await sides(w)).toEqual(FRIENDLY);
    back();
    await answers(w, A, B, B, "declined", key);
    await visit(w, B, A, B, A);
    expect(await sides(w)).toEqual(FRIENDLY);
  });

  test("nor is such a request accepted without the member", async () => {
    const { w, key, back } = await crossed();
    await w.graph.answer(B, A, true);
    await visit(w, A, B);
    back();
    await visit(w, A, B, A);
    expect(said(w, A, B, key)).toBeNull();
  });

  test("a no to the one takes back the yes to the other, as both made the friendship", async () => {
    const { w, key, back } = await crossed();
    back();
    expect(await w.graph.answer(A, B, true)).toMatchObject({ ok: true });
    expect((await sides(w))[0]).toBe("accepted, listed");
    await answers(w, B, A, A, "declined", key);
    await visit(w, A, A);
    expect([said(w, A, B, key)?.split(" ")[0], (await sides(w))[0]]).toEqual(["declined", "none"]);
  });

  test("a yes to a request the member never sent is to none of theirs, though its version can be told", async () => {
    const [key, createdAt] = ["3lzy2ji4nxx2k", "2026-12-02T00:00:00.000Z"];
    const record = { state: "accepted", requestId: key, createdAt, requests: [await requestRef(B, A, key, createdAt)] };
    // A date that A's own yes shows to B.
    expect(await isAsSent(await requestRef(A, B, key, createdAt), record, A, B)).toBe(false);
  });

  test("a yes still to be said goes to the other's request, whatever else it names", async () => {
    const { w, key, back } = await crossed();
    back();
    const ref = async (asker: Did, asked: Did) => ({
      uri: `${inboxOf(asked)}/${asker}/${REQUEST}/${key}`,
      cid: await recordCid(request(w, asker, asked, key)),
    });
    w.own.set(`${A} sh.unset.graph.delivery yes`, {
      $type: "sh.unset.graph.delivery",
      subject: B,
      kind: "friend-accepted",
      createdAt: "2026-12-03T00:00:00.000Z",
      requestId: key,
      responseTo: key,
      peerRequestId: key,
      requests: [await ref(A, B), await ref(B, A)],
    });
    await visit(w, A);
    expect(said(w, A, B, key)).toBe("accepted B's");
  });

  test("a friendship by the other's request is no yes to the member's own", async () => {
    const { w, key, back } = await crossed();
    back();
    w.own.set(`${B} ${FRIEND} ${A}`, {
      $type: FRIEND,
      subject: A,
      state: "accepted",
      createdAt: "2026-12-03T00:00:00.000Z",
      requestId: key,
      requests: [{ uri: `${inboxOf(A)}/${B}/${REQUEST}/${key}`, cid: await recordCid(BACK) }],
    });
    await visit(w, A, A);
    expect((await sides(w))[0]).toBe("pending");
  });
});
