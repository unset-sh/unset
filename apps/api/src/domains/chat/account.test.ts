import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import {
  type ChatAccount,
  type ChatAccountStore,
  type ChatServer,
  createChatAccountMaker,
  createChatBlocks,
  ensureAccount,
  LOCALPART,
  type Localpart,
  newLocalpart,
} from "./account.ts";
import { createChatAccountLifecycle } from "./lifecycle.ts";
import type { DeleteChatMedia, MediaDeletion } from "./media.ts";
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
    close: async (_did, state) => {
      calls.push(`close ${state}`);
      if (row !== null && row.state !== "deleted") row = { ...row, state };
    },
    reopen: async () => {
      calls.push("reopen");
      if (row?.state === "locked") row = { ...row, state: "ready" };
    },
    readyLocalpart: async () => (row?.state === "ready" ? row.localpart : null),
    readyOwner: async () => null,
  };
  return { port, calls, row: () => row };
}

describe("ensureAccount", () => {
  const LOCAL = "b".repeat(24) as Localpart;

  test("the first ticket draws a localpart and marks it ready; its first sign-in makes the Matrix user", async () => {
    const rows = store(null);
    const result = await ensureAccount(rows.port, DID);
    expect(result).toEqual({ ok: true, localpart: rows.row()?.localpart as Localpart });
    expect(rows.row()?.state).toBe("ready");
    expect(rows.calls).toEqual(["draw", "markReady"]);
  });

  test("a ready account is answered as it stands", async () => {
    const rows = store({ localpart: LOCAL, state: "ready" });
    expect(await ensureAccount(rows.port, DID)).toEqual({ ok: true, localpart: LOCAL });
    expect(rows.calls).toEqual([]);
  });

  test("a locked or deleted account is closed", async () => {
    for (const state of ["locked", "deleted"] as const) {
      const rows = store({ localpart: LOCAL, state });
      expect(await ensureAccount(rows.port, DID)).toEqual({ ok: false, reason: "closed" });
      expect(rows.calls).toEqual([]);
    }
  });
});

describe("making the Matrix users of accounts drawn at sign-up", () => {
  const LOCAL = "b".repeat(24) as Localpart;
  function maker(state: ChatAccount["state"] | null, answers: boolean[]) {
    const rows = store(state === null ? null : { localpart: LOCAL, state });
    const made: Localpart[] = [];
    const pending = {
      pending: async () => {
        const row = rows.row();
        return row?.state === "pending" ? [{ did: DID, localpart: row.localpart }] : [];
      },
      unassigned: async () => (rows.row() === null ? [DID] : []),
    };
    const make = createChatAccountMaker(
      { ...rows.port, ...pending },
      { create: async (localpart) => (made.push(localpart), answers.shift() ?? true) },
    );
    return { make, rows, made };
  }

  test("a homeserver that is down leaves the row pending; the next sweep makes the user and marks it ready", async () => {
    const { make, rows, made } = maker("pending", [false]);
    await make.now(DID);
    expect(rows.row()?.state).toBe("pending");
    expect(await make.sweep()).toBe(1);
    expect(rows.row()?.state).toBe("ready");
    expect(made).toEqual([LOCAL, LOCAL]);
    expect(await make.sweep()).toBe(0);
  });

  test("a member from before chat has no row; the sweep draws one and makes it ready, so a lookup finds them", async () => {
    const { make, rows, made } = maker(null, []);
    expect(await make.sweep()).toBe(1);
    expect(rows.row()?.state).toBe("ready");
    expect(made).toHaveLength(1);
    expect(made[0]).toBe(rows.row()?.localpart);
    expect(await rows.port.readyLocalpart(DID)).toBe(rows.row()?.localpart ?? null);
  });

  test("only a pending account is made; a ready, locked or deleted one is left alone", async () => {
    for (const state of ["ready", "locked", "deleted"] as const) {
      const { make, rows, made } = maker(state, []);
      await make.now(DID);
      expect(await make.sweep()).toBe(0);
      expect(made).toEqual([]);
      expect(rows.row()?.state).toBe(state);
    }
  });

  test("an error never reaches the sign-in, and an aborted sweep stops", async () => {
    const rows = store({ localpart: LOCAL, state: "pending" });
    const failing = createChatAccountMaker(
      {
        ...rows.port,
        find: () => Promise.reject(new Error("db down")),
        pending: async () => [],
        unassigned: async () => [],
      },
      { create: async () => expect.unreachable() },
    );
    expect(await failing.now(DID)).toBeUndefined();
    const { make, made } = maker("pending", []);
    expect(await make.sweep({ signal: AbortSignal.abort() })).toBe(0);
    expect(made).toEqual([]);
  });
});

describe("the account lifecycle", () => {
  const LOCAL = "b".repeat(24) as Localpart;
  function server(answer = true, media: MediaDeletion = "deleted") {
    const asked: string[] = [];
    const port: Pick<ChatServer, "create" | "endDevice" | "endDevices" | "deactivate" | "deleteAllBackups"> & {
      deleteMedia: DeleteChatMedia;
    } = {
      create: async () => expect.unreachable(),
      endDevice: async () => expect.unreachable(),
      endDevices: async (localpart) => (asked.push(`endDevices ${localpart}`), answer),
      deactivate: async (localpart) => (asked.push(`deactivate ${localpart}`), answer),
      deleteAllBackups: async (localpart) => (asked.push(`deleteAllBackups ${localpart}`), answer),
      deleteMedia: async (localpart, which) => (asked.push(`deleteMedia ${localpart} ${which}`), media),
    };
    return { port, asked };
  }
  const noWait = async () => undefined;
  const erasedAtDoor: string[] = [];
  const doorUp = async (localpart: string) => Boolean(erasedAtDoor.push(localpart));

  test("erase stops before the deactivation while a key backup is left, so the retry can still sign in to delete it", async () => {
    const rows = store({ localpart: LOCAL, state: "ready" });
    const synapse = server(false);
    const life = createChatAccountLifecycle(rows.port, synapse.port, doorUp, noWait);
    expect(await life.erase(DID)).toBe(false);
    expect(synapse.asked).toEqual([`deleteAllBackups ${LOCAL}`]);
    expect(rows.row()?.state).toBe("locked");
  });

  test("lock refuses tickets, then ends every device, and again once a ticket signed before it has expired", async () => {
    const rows = store({ localpart: LOCAL, state: "ready" });
    const synapse = server();
    const waited: number[] = [];
    const life = createChatAccountLifecycle(rows.port, synapse.port, doorUp, async (ms) => void waited.push(ms));
    expect(await life.lock(DID)).toBe(true);
    expect(rows.row()?.state).toBe("locked");
    expect(await ensureAccount(rows.port, DID)).toEqual({ ok: false, reason: "closed" });
    expect(synapse.asked).toEqual([`endDevices ${LOCAL}`, `endDevices ${LOCAL}`]);
    expect(waited).toEqual([(TICKET_LIFETIME_S + 5) * 1000]);
  });

  test("unlock lets tickets through again; the account and its keys were never touched", async () => {
    const rows = store({ localpart: LOCAL, state: "ready" });
    const life = createChatAccountLifecycle(rows.port, server().port, doorUp, noWait);
    await life.lock(DID);
    await life.unlock(DID);
    expect(await ensureAccount(rows.port, DID)).toEqual({ ok: true, localpart: LOCAL });
  });

  test("erase closes the account for good, deactivates the Matrix user, deletes their files and erases the door's rows", async () => {
    const rows = store({ localpart: LOCAL, state: "locked" });
    const synapse = server();
    erasedAtDoor.length = 0;
    const life = createChatAccountLifecycle(rows.port, synapse.port, doorUp, noWait);
    expect(await life.erase(DID)).toBe(true);
    expect(rows.row()?.state).toBe("deleted");
    expect(synapse.asked).toEqual([`deleteAllBackups ${LOCAL}`, `deactivate ${LOCAL}`, `deleteMedia ${LOCAL} all`]);
    expect(erasedAtDoor).toEqual([LOCAL]);
    // The door down is false too, so the caller repeats it; the homeserver is still asked.
    const doorDown = createChatAccountLifecycle(
      store({ localpart: LOCAL, state: "ready" }).port,
      server().port,
      async () => false,
      noWait,
    );
    expect(await doorDown.erase(DID)).toBe(false);
    await life.unlock(DID);
    expect(await life.lock(DID)).toBe(true);
    expect(rows.row()?.state).toBe("deleted");
  });

  test("erase deletes the key copy in the member's space after the door, and a PDS that does not delete it is logged, not fatal", async () => {
    const rows = store({ localpart: LOCAL, state: "ready" });
    const order: string[] = [];
    const eraseAtDoor = async () => Boolean(order.push("door"));
    let left = 0;
    const life = createChatAccountLifecycle(rows.port, server().port, eraseAtDoor, noWait, {
      forget: async (did) => Boolean(order.push(`copy ${did}`)),
      left: () => (left += 1),
    });
    expect(await life.erase(DID)).toBe(true);
    expect(order).toEqual(["door", `copy ${DID}`]);
    expect(left).toBe(0);
    for (const forget of [async () => false, async () => Promise.reject(new Error("pds down"))]) {
      const kept = createChatAccountLifecycle(
        store({ localpart: LOCAL, state: "ready" }).port,
        server().port,
        doorUp,
        noWait,
        {
          forget,
          left: () => (left += 1),
        },
      );
      expect(await kept.erase(DID)).toBe(true);
    }
    expect(left).toBe(2);
  });

  test("the homeserver down is false, with tickets already refused, so the caller can repeat it", async () => {
    const rows = store({ localpart: LOCAL, state: "ready" });
    const life = createChatAccountLifecycle(rows.port, server(false).port, doorUp, noWait);
    expect(await life.erase(DID)).toBe(false);
    // Locked, not deleted: a deletion that stops here leaves a chat account the member can unlock.
    expect(rows.row()?.state).toBe("locked");
    expect(await createChatAccountLifecycle(rows.port, server().port, doorUp, noWait).erase(DID)).toBe(true);
    expect(rows.row()?.state).toBe("deleted");
    const locked = store({ localpart: LOCAL, state: "ready" });
    expect(await createChatAccountLifecycle(locked.port, server(false).port, doorUp, noWait).lock(DID)).toBe(false);
    expect(locked.row()?.state).toBe("locked");
  });

  test("files left in the bucket keep the account locked, not deleted, until a retry deletes them", async () => {
    const rows = store({ localpart: LOCAL, state: "ready" });
    expect(
      await createChatAccountLifecycle(rows.port, server(true, "unavailable").port, doorUp, noWait).erase(DID),
    ).toBe(false);
    expect(rows.row()?.state).toBe("locked");
    expect(await createChatAccountLifecycle(rows.port, server().port, doorUp, noWait).erase(DID)).toBe(true);
    expect(rows.row()?.state).toBe("deleted");
  });

  test("a member without a chat account has nothing to erase or lock", async () => {
    const rows = store(null);
    const life = createChatAccountLifecycle(rows.port, server().port, doorUp, noWait);
    expect([await life.erase(DID), await life.lock(DID)]).toEqual([true, true]);
    expect(rows.calls).toEqual([]);
  });
});

describe("the ticket body", () => {
  test("lives 60 seconds, for the door, with a fresh jti", () => {
    const state = parseDoorState("S".repeat(43));
    if (state === null) throw new Error("state");
    const now = new Date("2026-12-02T12:00:00Z");
    const claims = {
      did: DID,
      localpart: "c".repeat(24) as Localpart,
      sessionRef: "ref",
      state,
      gate: "passkey" as const,
    };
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

describe("createChatBlocks", () => {
  const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
  const GONE = "did:plc:dddddddddddddddddddddddd" as Did;
  const rows = new Map<string, ChatAccount>([
    [DID, { localpart: "a".repeat(24) as Localpart, state: "ready" }],
    [OTHER, { localpart: "b".repeat(24) as Localpart, state: "pending" }],
    [GONE, { localpart: "g".repeat(24) as Localpart, state: "deleted" }],
  ]);
  const find = async (did: Did) => rows.get(did) ?? null;
  const recording = () => {
    const calls: string[] = [];
    const server = {
      ignore: async (me: Localpart, others: readonly Localpart[], on: boolean) => (
        calls.push(`${me} ${others.join(",")} ${on}`),
        true
      ),
    };
    return { calls, server };
  };

  test("the blocker ignores the blocked member's chat account, and stops on unblock", async () => {
    const { calls, server } = recording();
    const blocks = createChatBlocks({ find }, server);
    expect(await blocks.keep(DID, OTHER, true)).toBe(true);
    expect(await blocks.keep(DID, OTHER, false)).toBe(true);
    expect(calls).toEqual([`${"a".repeat(24)} ${"b".repeat(24)} true`, `${"a".repeat(24)} ${"b".repeat(24)} false`]);
  });

  test("nothing to do without chat or a chat account on either side; a homeserver that did not keep it is false", async () => {
    const never = { ignore: async () => expect.unreachable() };
    expect(await createChatBlocks({ find }, undefined).keep(DID, OTHER, true)).toBe(true);
    expect(await createChatBlocks({ find }, never).keep(DID, "did:plc:cccccccccccccccccccccccc" as Did, true)).toBe(
      true,
    );
    expect(await createChatBlocks({ find }, { ignore: async () => false }).keep(DID, OTHER, true)).toBe(false);
  });

  test("a sync ignores every blocked member with chat at once, and signs in for none when there is nobody", async () => {
    const { calls, server } = recording();
    const blocks = createChatBlocks({ find }, server);
    expect(await blocks.sync(DID, [OTHER, GONE, "did:plc:cccccccccccccccccccccccc"])).toBe(true);
    expect(calls).toEqual([`${"a".repeat(24)} ${"b".repeat(24)} true`]);
    expect(await blocks.sync(DID, [GONE])).toBe(true);
    expect(await blocks.sync(OTHER, [])).toBe(true);
    expect(await blocks.sync("did:plc:cccccccccccccccccccccccc" as Did, [OTHER])).toBe(true);
    expect(calls).toHaveLength(1);
  });
});
