// The chat account rows (chat-account-store.ts, migration 20261202154912_chat_account) against real Postgres,
// connected as `backend`: one localpart per member however many first tickets race, and the table's own checks.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Localpart, newLocalpart } from "../../domains/chat/account.ts";
import type { Did } from "../../domains/identity/index.ts";
import {
  createChatAccountStore,
  createChatHistoryMarks,
  createChatKeyResets,
  createDoorPasskeyFlags,
} from "./chat-account-store.ts";
import { createChatJtiStore } from "./chat-jti-store.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend", 8);
});
afterAll(() => postgres.stop());

let next = 0;
const newDid = () =>
  `did:plc:${String(next++)
    .replace(/\d/g, (digit) => "cdefghijkl"[Number(digit)] ?? "")
    .padStart(24, "a")}` as Did;

describe("chat account store", () => {
  test("a member has no account until drawn, then a pending one that becomes ready", async () => {
    const store = createChatAccountStore(backend);
    const did = newDid();
    expect(await store.find(did)).toBeNull();
    const localpart = newLocalpart();
    expect(await store.draw(did, localpart)).toEqual({ localpart, state: "pending" });
    expect(await store.readyLocalpart(did)).toBeNull();
    await store.markReady(did);
    expect(await store.find(did)).toEqual({ localpart, state: "ready" });
    expect(await store.readyLocalpart(did)).toBe(localpart);
    expect(await store.readyOwner(localpart)).toBe(did);
  });

  test("a member who signed in before chat has no row until drawn; then they are no longer unassigned", async () => {
    const store = createChatAccountStore(backend);
    // Not newDid(): its digits fold to "b", so its first DIDs repeat.
    const did = `did:plc:${"o".repeat(24)}` as Did;
    await postgres.sql(
      database,
      `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
    );
    expect(await store.unassigned(1000)).toContain(did);
    await store.draw(did, newLocalpart());
    expect(await store.unassigned(1000)).not.toContain(did);
  });

  test("the door's word on chat passkeys: none until it says yes, and no again after", async () => {
    const flags = createDoorPasskeyFlags(backend);
    const did = newDid();
    expect(await flags.has(did)).toBe(false);
    await createChatAccountStore(backend).draw(did, newLocalpart());
    expect(await flags.has(did)).toBe(false);
    await flags.set(did, true);
    expect(await flags.has(did)).toBe(true);
    await flags.set(did, false);
    expect(await flags.has(did)).toBe(false);
  });

  test("a history deletion is kept as its time, which backend reads and moves on", async () => {
    const marks = createChatHistoryMarks(backend);
    const did = newDid();
    await createChatAccountStore(backend).draw(did, newLocalpart());
    expect(await marks.deletedAt(did)).toBeNull();
    const at = new Date("2026-12-03T08:00:00.000Z");
    await marks.mark(did, at);
    expect(await marks.deletedAt(did)).toEqual(at);
    await marks.mark(did, new Date(at.getTime() + 1000));
    expect((await marks.deletedAt(did))?.getTime()).toBe(at.getTime() + 1000);
  });

  test("a key reset is kept as its time, which backend reads; a member with no account has none", async () => {
    const resets = createChatKeyResets(backend);
    const did = newDid();
    expect(await resets.resetAt(did)).toBeNull();
    await createChatAccountStore(backend).draw(did, newLocalpart());
    expect(await resets.resetAt(did)).toBeNull();
    const at = new Date("2026-12-12T07:00:00.000Z");
    await resets.mark(did, at);
    expect(await resets.resetAt(did)).toEqual(at);
  });

  test("racing first tickets keep one localpart", async () => {
    const store = createChatAccountStore(backend);
    const did = newDid();
    const drawn = await Promise.all(Array.from({ length: 8 }, () => store.draw(did, newLocalpart())));
    expect(new Set(drawn.map((account) => account.localpart)).size).toBe(1);
  });

  test("ready never goes back, and a locked account is not ready", async () => {
    const store = createChatAccountStore(backend);
    const did = newDid();
    await store.draw(did, newLocalpart());
    await postgres.sql(database, `UPDATE app.chat_account SET state = 'locked' WHERE did = '${did}'`);
    await store.markReady(did);
    expect((await store.find(did))?.state).toBe("locked");
    expect(await store.readyLocalpart(did)).toBeNull();
    expect(await store.readyOwner((await store.find(did))?.localpart as Localpart)).toBeNull();
  });

  test("lock and unlock move a ready account and back; a deleted one stays deleted", async () => {
    const store = createChatAccountStore(backend);
    const did = newDid();
    const localpart = newLocalpart();
    await store.draw(did, localpart);
    await store.markReady(did);
    await store.close(did, "locked");
    expect(await store.find(did)).toEqual({ localpart, state: "locked" });
    await store.reopen(did);
    expect(await store.find(did)).toEqual({ localpart, state: "ready" });
    await store.close(did, "deleted");
    await store.close(did, "locked");
    await store.reopen(did);
    expect(await store.find(did)).toEqual({ localpart, state: "deleted" });
  });

  test("the table refuses a malformed localpart, a taken one, an unknown state and a bad DID", async () => {
    const store = createChatAccountStore(backend);
    const taken = newLocalpart();
    await store.draw(newDid(), taken);
    await expect(store.draw(newDid(), taken)).rejects.toThrow();
    await expect(store.draw(newDid(), "UPPER".repeat(5).slice(0, 24) as Localpart)).rejects.toThrow();
    await expect(store.draw("did:example:x" as Did, newLocalpart())).rejects.toThrow();
    const did = newDid();
    await store.draw(did, newLocalpart());
    await expect(backend`UPDATE app.chat_account SET state = 'gone' WHERE did = ${did}`).rejects.toThrow();
  });

  test("backend cannot rewrite a localpart; it deletes a row only when the member is erased (member-rows.ts)", async () => {
    const did = newDid();
    await createChatAccountStore(backend).draw(did, newLocalpart());
    await expect(
      backend`UPDATE app.chat_account SET localpart = ${newLocalpart()} WHERE did = ${did}`,
    ).rejects.toThrow();
    await backend`DELETE FROM app.chat_account WHERE did = ${did}`;
    expect(await createChatAccountStore(backend).find(did)).toBeNull();
  });

  test("a door lookup's jti is accepted once, and expired ones are dropped", async () => {
    const burn = createChatJtiStore(backend);
    const exp = Math.floor(Date.now() / 1000) + 60;
    expect(await burn("j".repeat(22), exp)).toBe(true);
    expect(await burn("j".repeat(22), exp)).toBe(false);
    await postgres.sql(database, `INSERT INTO app.chat_jti VALUES ('${"o".repeat(22)}', now() - interval '1 hour')`);
    await burn("k".repeat(22), exp);
    expect(await postgres.sql(database, `SELECT count(*) FROM app.chat_jti WHERE jti = '${"o".repeat(22)}'`)).toBe("0");
    await expect(burn("short", exp)).rejects.toThrow();
  });
});
