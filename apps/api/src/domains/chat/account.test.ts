import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import {
  type ChatAccount,
  type ChatAccountStore,
  ensureAccount,
  LOCALPART,
  type Localpart,
  newLocalpart,
} from "./account.ts";
import { parseDoorState, sessionRef, TICKET_LIFETIME_S, ticketBody } from "./ticket.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

describe("newLocalpart", () => {
  test("is 24 lower-case letters and digits, from randomness alone", () => {
    const drawn = new Set(Array.from({ length: 200 }, () => newLocalpart()));
    expect(drawn.size).toBe(200);
    for (const localpart of drawn) expect(localpart).toMatch(LOCALPART);
    // Nothing of the DID can reach it: its only input is the random source.
    expect<string>(newLocalpart((bytes) => bytes.fill(0))).toBe("a".repeat(24));
  });

  test("skips the bytes that would bias it", () => {
    let call = 0;
    const random = (bytes: Uint8Array) => (call++ === 0 ? bytes.fill(255) : bytes.fill(37));
    expect<string>(newLocalpart(random)).toBe("b".repeat(24));
  });
});

function store(initial: ChatAccount | null) {
  let row = initial;
  const calls: string[] = [];
  const port: ChatAccountStore = {
    find: async () => row,
    draw: async (_did, localpart) => {
      calls.push("draw");
      row ??= { localpart, state: "pending" };
      return row;
    },
    markReady: async () => {
      calls.push("markReady");
      if (row?.state === "pending") row = { ...row, state: "ready" };
    },
    readyLocalpart: async () => (row?.state === "ready" ? row.localpart : null),
    readyOwner: async () => null,
  };
  return { port, calls, row: () => row };
}

describe("ensureAccount", () => {
  const LOCAL = "b".repeat(24) as Localpart;

  test("the first ticket draws a localpart, creates it at chat-admin and marks it ready", async () => {
    const rows = store(null);
    const created: string[] = [];
    const result = await ensureAccount(
      { store: rows.port, create: async (localpart) => (created.push(localpart), true) },
      DID,
    );
    expect(result.ok).toBe(true);
    expect(created).toEqual([rows.row()?.localpart as string]);
    expect(rows.row()?.state).toBe("ready");
  });

  test("a ready account is not created again", async () => {
    const rows = store({ localpart: LOCAL, state: "ready" });
    const result = await ensureAccount({ store: rows.port, create: async () => expect.unreachable() }, DID);
    expect(result).toEqual({ ok: true, localpart: LOCAL });
    expect(rows.calls).toEqual([]);
  });

  test("chat-admin down leaves it pending, and the next ticket tries the same localpart again", async () => {
    const rows = store(null);
    expect(await ensureAccount({ store: rows.port, create: async () => false }, DID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const first = rows.row();
    expect(first?.state).toBe("pending");
    const again: string[] = [];
    const result = await ensureAccount({ store: rows.port, create: async (l) => (again.push(l), true) }, DID);
    expect(result).toEqual({ ok: true, localpart: first?.localpart as Localpart });
    expect(again).toEqual([first?.localpart as string]);
  });

  test("a locked or deleted account is closed, and chat-admin is not asked", async () => {
    for (const state of ["locked", "deleted"] as const) {
      const rows = store({ localpart: LOCAL, state });
      const result = await ensureAccount({ store: rows.port, create: async () => expect.unreachable() }, DID);
      expect(result).toEqual({ ok: false, reason: "closed" });
    }
  });
});

describe("the ticket body", () => {
  test("lives 60 seconds, for the door, with a fresh jti", () => {
    const state = parseDoorState("S".repeat(43));
    if (state === null) throw new Error("state");
    const now = new Date("2026-12-02T12:00:00Z");
    const claims = { did: DID, localpart: "c".repeat(24) as Localpart, sessionRef: "ref", state };
    const one = ticketBody(claims, now);
    expect(one).toMatchObject({ aud: "chat-door", exp: now.getTime() / 1000 + TICKET_LIFETIME_S, ...claims });
    expect(one.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(ticketBody(claims, now).jti).not.toBe(one.jti);
    expect(parseDoorState("short")).toBeNull();
  });

  test("names the session by a one-way reference", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const ref = await sessionRef(id);
    expect(ref).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ref).toBe(await sessionRef(id));
    expect(ref).not.toContain(id);
    expect(await sessionRef("00000000-0000-4000-8000-000000000002")).not.toBe(ref);
  });
});
