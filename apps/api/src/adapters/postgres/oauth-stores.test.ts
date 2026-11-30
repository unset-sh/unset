// P2.08h: the sealed stores honour GetOptions.signal (@atproto-labs/simple-store 0.5.1 dist/simple-store.d.ts): a read
// or delete past the caller's deadline is refused before its query runs, so it takes no connection.
import { describe, expect, test } from "bun:test";
import type { Logger } from "../../shared/log/index.ts";
import { createSealer, parseKeyring } from "../seal/index.ts";
import { createOAuthSessionStore, createOAuthStateStore } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { sealedContext } from "./sealed-columns.ts";

const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createSealer(keyring);
const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

/** A stand-in for Bun.sql's tagged function: each query is lazy, and running one is counted. */
function countingPool(rows: unknown[] = []) {
  const counts = { ran: 0, cancelled: 0 };
  const query = () => ({
    then: (resolve: (rows: unknown[]) => void) => {
      counts.ran += 1;
      resolve(rows);
    },
    cancel: () => {
      counts.cancelled += 1;
    },
  });
  const pool = Object.assign(query, { unsafe: query, options: { prepare: true } }) as unknown as Pool;
  return { pool, counts };
}

describe("oauth stores", () => {
  test("get_and_del_past_the_deadline_run_no_query", async () => {
    const { pool, counts } = countingPool();
    const signal = AbortSignal.abort();
    const session = createOAuthSessionStore({ pool, sealer, log });
    const state = createOAuthStateStore({ pool, sealer, log });
    await expect(session.get(DID, { signal })).rejects.toMatchObject({ code: "http.deadline" });
    await expect(state.get("state-1", { signal })).rejects.toMatchObject({ code: "http.deadline" });
    await expect(session.del(DID, { signal })).rejects.toMatchObject({ code: "http.deadline" });
    await expect(state.del("state-1", { signal })).rejects.toMatchObject({ code: "http.deadline" });
    expect(counts).toEqual({ ran: 0, cancelled: 4 });
  });

  test("without_a_signal_the_query_runs", async () => {
    const { pool, counts } = countingPool();
    expect(await createOAuthSessionStore({ pool, sealer, log }).get(DID)).toBeUndefined();
    expect(counts.ran).toBe(1);
  });

  // A key ring that lacks the key a row was sealed with is a configuration fault, not a bad row: nothing is deleted.
  test("unknown_key_id_keeps_the_row_and_reads_as_unavailable", async () => {
    const other = parseKeyring(JSON.stringify({ active: "k2", keys: { k2: Buffer.alloc(32, 9).toString("base64") } }));
    if (other === undefined) throw new Error("test keyring did not parse");
    const sealed = createSealer(other).sealJson({ verifier: "v" }, sealedContext("app.oauth_state.sealed", "state-1"));
    const { pool, counts } = countingPool([{ sealed }]);
    const state = createOAuthStateStore({ pool, sealer, log });
    await expect(state.get("state-1")).rejects.toMatchObject({ code: "service.unavailable", status: 503 });
    expect(counts.ran).toBe(1); // the select only: no delete

    const sessionSealed = createSealer(other).sealJson(
      { authMethod: { method: "none" } },
      sealedContext("app.oauth_session.sealed", DID),
    );
    const session = countingPool([{ sealed: sessionSealed }]);
    await expect(createOAuthSessionStore({ pool: session.pool, sealer, log }).get(DID)).rejects.toMatchObject({
      code: "service.unavailable",
    });
    expect(session.counts.ran).toBe(1);
  });

  test("a_damaged_seal_is_deleted_and_reads_as_missing", async () => {
    const { pool, counts } = countingPool([{ sealed: "s1.k1.not-a-seal" }]);
    expect(await createOAuthSessionStore({ pool, sealer, log }).get(DID)).toBeUndefined();
    expect(counts.ran).toBe(2); // the select, then the delete of that exact value
  });
});
