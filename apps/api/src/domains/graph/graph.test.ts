// Two members asking, answering and ending, over an in-memory stand-in for their private spaces, inboxes and lists.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { createGraph, type GraphPorts } from "./graph.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;

function world(open = false) {
  const own = new Map<string, unknown>(); // did collection rkey
  const spaces = new Map<string, unknown>(); // space writer collection rkey
  const lists = new Map<string, Set<string>>(); // did type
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
    newKey: () => `k${key++}`,
    now: () => `2026-12-02T00:00:${String(clock++).padStart(2, "0")}Z`,
  };
  return { graph: createGraph(ports), list, own };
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
