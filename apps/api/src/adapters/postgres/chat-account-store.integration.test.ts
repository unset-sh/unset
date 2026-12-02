// The chat account rows (chat-account-store.ts, migration 20261202154912_chat_account) against real Postgres,
// connected as `backend`: one localpart per member however many first tickets race, and the table's own checks.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Localpart, newLocalpart } from "../../domains/chat/account.ts";
import type { Did } from "../../domains/identity/index.ts";
import { createChatAccountStore } from "./chat-account-store.ts";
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
    .padStart(24, "a")
    .replace(/[^a-z2-7]/g, "b")}` as Did;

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

  test("backend cannot delete rows or rewrite a localpart", async () => {
    const did = newDid();
    await createChatAccountStore(backend).draw(did, newLocalpart());
    await expect(backend`DELETE FROM app.chat_account WHERE did = ${did}`).rejects.toThrow();
    await expect(
      backend`UPDATE app.chat_account SET localpart = ${newLocalpart()} WHERE did = ${did}`,
    ).rejects.toThrow();
  });
});
