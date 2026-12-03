// Two members asking, answering and ending, over an in-memory stand-in for their private spaces, inboxes and lists.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { createGraph, type GraphPorts } from "./graph.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const C = "did:plc:cccccccccccccccccccccccc" as Did;

function world(open = false, chatKeeps = true) {
  const own = new Map<string, unknown>(); // did collection rkey
  const spaces = new Map<string, unknown>(); // space writer collection rkey
  const lists = new Map<string, Set<string>>(); // did type
  const told: string[] = [];
  const chat: string[] = [];
  let clock = 0;
  let key = 0;
  const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });
  const list = (did: string, type: string) => {
    const held = lists.get(`${did} ${type}`) ?? new Set<string>();
    lists.set(`${did} ${type}`, held);
    return held;
  };
  const ports: GraphPorts = {
    own: {
      get: (did, c, r) => ok(own.has(`${did} ${c} ${r}`) ? { value: own.get(`${did} ${c} ${r}`) } : null),
      list: (did, c) =>
        ok(
          [...own]
            .filter(([k]) => k.startsWith(`${did} ${c} `))
            .map(([k, value]) => ({ rkey: k.split(" ")[2] as string, value })),
        ),
      put: (did, c, r, v) => ok(own.set(`${did} ${c} ${r}`, v)),
      remove: (did, c, r) => ok(own.delete(`${did} ${c} ${r}`)),
    },
    foreign: {
      put: (did, space, c, r, v) => ok(spaces.set(`${space} ${did} ${c} ${r}`, v)),
      remove: (did, space, c, r) => ok(spaces.delete(`${space} ${did} ${c} ${r}`)),
    },
    members: {
      ensure: (did, type) => ok(`at:space/${did}/${type}/self`),
      add: (did, type, dids) => ok(dids.forEach((d) => list(did, type).add(d))),
      remove: (did, type, dids) => ok(dids.forEach((d) => list(did, type).delete(d))),
      list: (did, type) => ok([...list(did, type)]),
      bar: (did, dids) => ok(dids.forEach((d) => list(did, "barred").add(d))),
    },
    reader: {
      read: async (_viewer, space, repo, c, r) => {
        const value = spaces.get(`${space} ${repo} ${c} ${r}`);
        return value === undefined ? { ok: false, reason: "not_found" } : { ok: true, value };
      },
      list: async (_viewer, space, repo, c) => ({
        ok: true,
        records: [...spaces]
          .filter(([k]) => k.startsWith(`${space} ${repo} ${c} `))
          .map(([k, value]) => ({ rkey: k.split(" ")[3] as string, value })),
      }),
      writers: async (_viewer, space) => ({
        ok: true,
        repos: [
          ...new Set([...spaces.keys()].filter((k) => k.startsWith(`${space} `)).map((k) => k.split(" ")[1] as Did)),
        ],
      }),
    },
    followsOpen: async () => open,
    isMember: async () => true,
    tell: async (to, reason, about) => void told.push(`${reason} ${about} -> ${to}`),
    chat: async (me, other, on) => (chat.push(`${me} ${on ? "ignores" : "unignores"} ${other}`), chatKeeps),
    newKey: () => `k${key++}`,
    now: () => `2026-12-02T00:00:${String(clock++).padStart(2, "0")}Z`,
  };
  return { graph: createGraph(ports), list, own, told, chat };
}

describe("follows", () => {
  test("a request waits for approval, then the asker follows and reads the followers' space", async () => {
    const { graph, list } = world();
    expect(await graph.ask(A, B, "follow")).toEqual({ ok: true, value: "pending" });
    const inbox = await graph.inbox(B);
    expect(inbox.ok && inbox.value.requests.map((r) => `${r.kind} ${r.did}`)).toEqual([`follow ${A}`]);
    expect((await graph.answer(B, A, "follow", true)).ok).toBe(true);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "pending" });
    await graph.inbox(A);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "accepted" });
    const again = await graph.inbox(B);
    expect(again.ok && again.value.requests).toEqual([]);
  });

  test("an open account approves follow requests when it reads its inbox", async () => {
    const { graph, list } = world(true);
    await graph.ask(A, B, "follow");
    const inbox = await graph.inbox(B);
    expect(inbox.ok && inbox.value.requests).toEqual([]);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([A]);
  });

  test("a denied request is not shown again; unfollowing takes the asker off the followers' space", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "follow");
    await graph.answer(B, A, "follow", false);
    const denied = await graph.inbox(B);
    expect(denied.ok && denied.value.requests).toEqual([]);
    expect(await graph.end(A, B, "follow")).toEqual({ ok: true, value: undefined });
    await graph.ask(A, B, "follow");
    await graph.answer(B, A, "follow", true);
    await graph.inbox(A);
    await graph.end(A, B, "follow");
    await graph.inbox(B);
    expect([...list(B, "sh.unset.space.followers")]).toEqual([]);
  });
});

describe("friendships", () => {
  test("both sides admit each other once accepted, and an old notice never ends a new friendship", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, "friend", true);
    await graph.inbox(A);
    expect([...list(A, "sh.unset.space.friends")]).toEqual([B]);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([A]);
    await graph.end(A, B, "friend");
    await graph.inbox(B);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([]);
    await graph.ask(B, A, "friend");
    await graph.answer(A, B, "friend", true);
    await graph.inbox(B);
    await graph.inbox(B);
    expect([...list(B, "sh.unset.space.friends")]).toEqual([A]);
    expect(await graph.side(B, A, "friend")).toEqual({ ok: true, value: "accepted" });
  });

  test("the people chosen are replaced as a whole, never the member", async () => {
    const { graph } = world();
    await graph.choose(A, [B, A]);
    expect(await graph.chosen(A)).toEqual({ ok: true, value: [B] });
    await graph.choose(A, []);
    expect(await graph.chosen(A)).toEqual({ ok: true, value: [] });
  });
});

describe("blocks and mutes", () => {
  test("blocking ends both sides, bars the inbox and hides the account's requests; unblocking keeps them ended", async () => {
    const { graph, list } = world();
    await graph.ask(A, B, "friend");
    await graph.answer(B, A, "friend", true);
    await graph.ask(B, A, "follow");
    await graph.answer(A, B, "follow", true);
    await graph.inbox(A);
    await graph.inbox(B);
    expect(await graph.block(A, B)).toEqual({ ok: true, value: undefined });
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

  test("a block is kept on the chat side and an unblock clears it; a chat side not kept fails, to be repeated", async () => {
    const { graph, chat } = world();
    expect(await graph.block(A, B)).toEqual({ ok: true, value: undefined });
    expect(await graph.unblock(A, B)).toEqual({ ok: true, value: undefined });
    expect(chat).toEqual([`${A} ignores ${B}`, `${A} unignores ${B}`]);
    // Chat down: everything but the chat side is still done.
    const down = world(false, false);
    await down.graph.ask(A, B, "friend");
    await down.graph.answer(B, A, "friend", true);
    await down.graph.inbox(A);
    expect(await down.graph.block(A, B)).toEqual({ ok: false, failure: "failed" });
    expect(await down.graph.safety(A, B)).toEqual({ ok: true, value: { blocked: true, muted: false } });
    expect([...down.list(A, "barred")]).toEqual([B]);
    expect([...down.list(A, "sh.unset.space.friends")]).toEqual([]);
    expect(await down.graph.side(A, B, "friend")).toEqual({ ok: true, value: "none" });
    expect(await down.graph.unblock(A, B)).toEqual({ ok: false, failure: "failed" });
  });

  test("a muted account's requests are not listed, yet an open account still takes its follow", async () => {
    const { graph, list } = world(true);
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

  test("no one blocks or mutes themself", async () => {
    const { graph } = world();
    expect(await graph.block(A, A)).toEqual({ ok: false, failure: "self" });
    expect(await graph.mute(A, A, true)).toEqual({ ok: false, failure: "self" });
  });
});

describe("telling the other member", () => {
  test("a request, its approval and an unfollow each leave a pointer in the other's notifications", async () => {
    const { graph, told } = world();
    await graph.ask(A, B, "follow");
    await graph.answer(B, A, "follow", true);
    await graph.inbox(A);
    await graph.end(A, B, "follow");
    expect(told).toEqual([`follow_request ${A} -> ${B}`, `follow_accepted ${B} -> ${A}`, `follow_ended ${A} -> ${B}`]);
  });

  test("a request from someone the member blocked or muted is never announced", async () => {
    const { graph, told } = world();
    await graph.block(B, A);
    await graph.ask(A, B, "follow");
    await graph.mute(B, C, true);
    await graph.ask(C, B, "friend");
    expect(told.filter((line) => line.endsWith(`-> ${B}`))).toEqual([]);
  });

  test("a member's follow shows accepted from the other's notice alone, without reading the whole inbox", async () => {
    const { graph } = world();
    await graph.ask(A, B, "follow");
    await graph.answer(B, A, "follow", true);
    await graph.sync(A, B);
    expect(await graph.side(A, B, "follow")).toEqual({ ok: true, value: "accepted" });
  });
});
