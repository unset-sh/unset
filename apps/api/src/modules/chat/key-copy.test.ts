import { describe, expect, mock, test } from "bun:test";
import type { ChatAccount, ChatAccountStore } from "../../domains/chat/account.ts";
import { newLocalpart } from "../../domains/chat/account.ts";
import type { SpaceCopyOp } from "../../domains/chat/door-ask.ts";
import { sessionRef } from "../../domains/chat/ticket.ts";
import { parseDid } from "../../domains/identity/index.ts";
import { createChat } from "./service.ts";
import type { SpaceCopyPort } from "./contracts.ts";

const parsedDid = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa");
if (parsedDid === null) throw new Error("Invalid fixture DID");
const DID = parsedDid;
const SESSION = "00000000-0000-4000-8000-000000000001";
const SIGNED_IN = new Date("2026-12-03T12:00:00.000Z");
const NOW = new Date("2026-12-03T13:00:00.000Z");
const FILE = new Uint8Array([1, 2, 3]);
const STATUS = { available: true, writable: true, savedAt: "2026-12-03T11:00:00.000Z", keyCount: 7 };

async function world(
  options: {
    door?: boolean;
    copies?: boolean;
    account?: ChatAccount | null;
    deletedAt?: Date | null;
    live?: boolean;
    provider?: Partial<SpaceCopyPort>;
  } = {},
) {
  const account =
    options.account === undefined
      ? { localpart: newLocalpart((bytes) => bytes.fill(0)), state: "ready" as const }
      : options.account;
  const accounts: ChatAccountStore = {
    find: async () => account,
    draw: async () => expect.unreachable(),
    markReady: async () => expect.unreachable(),
    close: async () => expect.unreachable(),
    reopen: async () => expect.unreachable(),
    readyLocalpart: async () => expect.unreachable(),
    readyOwner: async () => expect.unreachable(),
  };
  const copies = {
    status: mock(options.provider?.status ?? (async () => STATUS)),
    save: mock(options.provider?.save ?? (async () => true)),
    read: mock(options.provider?.read ?? (async () => FILE)),
    remove: async () => expect.unreachable(),
  };
  const ref = await sessionRef(SESSION);
  const chat = createChat({
    viewerOf: async () => expect.unreachable(),
    stepUp: async () => expect.unreachable(),
    count: async () => expect.unreachable(),
    accounts,
    ...(options.door === false
      ? {}
      : {
          doorAsk: {
            read: async (_cmd, token) => {
              if (token !== "status" && token !== "save" && token !== "read") return null;
              return { cmd: "space_copy", op: token, viewer: DID, sessionRef: ref };
            },
            liveSessions: async () => (options.live === false ? [] : [{ id: SESSION, createdAt: SIGNED_IN }]),
          } satisfies NonNullable<Parameters<typeof createChat>[0]["doorAsk"]>,
        }),
    ...(options.copies === false ? {} : { spaceCopies: copies }),
    historyMarks: {
      mark: async () => expect.unreachable(),
      deletedAt: async () => options.deletedAt ?? null,
    },
    now: () => NOW,
  });
  const ask = (op: SpaceCopyOp) =>
    op === "status"
      ? chat.spaceCopyStatus(op)
      : op === "read"
        ? chat.readSpaceCopy(op)
        : chat.saveSpaceCopy(op, FILE, 7);
  return { copies, ask };
}

describe("chat key-copy orchestration", () => {
  test("without the door every operation is unavailable and the copy provider is untouched", async () => {
    const { ask, copies } = await world({ door: false });
    for (const op of ["status", "save", "read"] as const) expect(await ask(op)).toBe("unavailable");
    expect(copies.status).not.toHaveBeenCalled();
    expect(copies.save).not.toHaveBeenCalled();
    expect(copies.read).not.toHaveBeenCalled();
  });

  test("without a copy provider status is disabled, saving unavailable and reading not found", async () => {
    const { ask } = await world({ copies: false });
    expect(await ask("status")).toEqual({ available: false, writable: false, savedAt: null, keyCount: null });
    expect(await ask("save")).toBe("unavailable");
    expect(await ask("read")).toBe("not_found");
  });

  test("provider refusals retain the unavailable and not-found distinction", async () => {
    const unavailable = await world({
      provider: {
        status: async () => "unavailable",
        save: async () => false,
        read: async () => "unavailable",
      },
    });
    for (const op of ["status", "save", "read"] as const) expect(await unavailable.ask(op)).toBe("unavailable");
    expect(await (await world({ provider: { read: async () => null } })).ask("read")).toBe("not_found");
  });

  test("a provider's nonwritable status stays nonwritable", async () => {
    const { ask } = await world({ provider: { status: async () => ({ ...STATUS, writable: false }) } });
    expect(await ask("status")).toEqual({ ...STATUS, writable: false });
  });

  // ASVS 8.3.1: refusal at the trusted service boundary must prevent provider access.
  test("a session no longer live cannot inspect, save or read a copy", async () => {
    const { ask, copies } = await world({ live: false });
    for (const op of ["status", "save", "read"] as const) expect(await ask(op)).toBeNull();
    expect(copies.status).not.toHaveBeenCalled();
    expect(copies.save).not.toHaveBeenCalled();
    expect(copies.read).not.toHaveBeenCalled();
  });

  test("a missing account or deletion at the session's creation blocks writes, while reads remain available", async () => {
    for (const options of [{ account: null }, { deletedAt: SIGNED_IN }]) {
      const { ask, copies } = await world(options);
      expect(await ask("status")).toEqual({ ...STATUS, writable: false });
      expect(await ask("save")).toBeNull();
      expect(copies.save).not.toHaveBeenCalled();
      expect(await ask("read")).toEqual(FILE);
      expect(copies.read).toHaveBeenCalledWith(DID);
    }
  });

  test("a session after deletion saves the exact bytes, key count and supplied clock for its viewer", async () => {
    const { ask, copies } = await world({ deletedAt: new Date(SIGNED_IN.getTime() - 1) });
    expect(await ask("status")).toEqual(STATUS);
    expect(await ask("save")).toBe(true);
    expect(copies.save).toHaveBeenCalledTimes(1);
    expect(copies.save).toHaveBeenCalledWith(DID, FILE, 7, NOW);
  });
});
