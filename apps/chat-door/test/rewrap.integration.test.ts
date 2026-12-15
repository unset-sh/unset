// The door's `seal:rewrap` (src/rewrap.ts) against real Postgres as role `door`: lock keys and passkey salts sealed
// under one key move to the newly active key and open with it alone, and the run reports none left.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createSealer, type Keyring, parseKeyring } from "@unset-sh/seal";
import { createLogger } from "../src/routes.ts";
import { rewrapDoor } from "../src/rewrap.ts";
import { createStore } from "../src/store.ts";
import { startDoorDatabase } from "./postgres.ts";

let db: Awaited<ReturnType<typeof startDoorDatabase>>;
beforeAll(async () => {
  db = await startDoorDatabase();
});
afterAll(() => db.stop());

const key = (fill: number) => Buffer.alloc(32, fill).toString("base64");
const keyring = (active: string, keys: Record<string, string>) =>
  parseKeyring(JSON.stringify({ active, keys })) as Keyring;
const onlyA = keyring("a", { a: key(1) });
const aThenB = keyring("b", { a: key(1), b: key(2) });
const onlyB = keyring("b", { b: key(2) });

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const LOCAL = "a".repeat(24);
const lockKey = new Uint8Array(32).fill(9);
const salt = new Uint8Array(32).fill(4);

describe("the door's seal:rewrap", () => {
  test("moves lock keys and salts to the active key, which alone then opens them", async () => {
    const before = createStore(db.pool, createSealer(onlyA));
    const browserHash = new Uint8Array(32).fill(3);
    await before.browsers.add({
      id: randomUUID(),
      browserHash,
      did: DID,
      localpart: LOCAL,
      deviceId: "ABCDEFGHJKLMNPQR",
      sessionId: "01HZZZZZZZZZZZZZZZZZZZZZZZ",
      sessionRef: "R".repeat(43),
      lockKey,
    });
    await before.passkeys.salt(LOCAL, salt);
    const lines: string[] = [];
    const log = createLogger({
      service: "chat-door-rewrap",
      commit: "0".repeat(40),
      env: "test",
      write: (line) => lines.push(line),
    });

    expect(await rewrapDoor(db.pool, aThenB, log)).toBe(0);

    const after = createStore(db.pool, createSealer(onlyB));
    expect((await after.browsers.find(browserHash, DID))?.lockKey).toEqual(lockKey);
    expect(await after.passkeys.salt(LOCAL, new Uint8Array(32))).toEqual(salt);
    type Line = { event: string; column?: string; kid?: string; count?: number };
    const moved = lines.map((line) => JSON.parse(line) as Line).filter((line) => line.event === "seal.rewrap_moved");
    expect(moved.map(({ column, kid, count }) => [column, kid, count])).toEqual([
      ["door.browser.lock_key", "a", 1],
      ["door.prf_salt.salt", "a", 1],
    ]);
    expect(lines.join("\n")).not.toContain(LOCAL);
  });
});
