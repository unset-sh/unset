// The sealed stores honour GetOptions.signal: a read or delete past the caller's deadline is refused before its query
// runs, so it takes no connection.
import { describe, expect, test } from "bun:test";
import type { Logger } from "../../shared/log/index.ts";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import { createOAuthSessionStore, createOAuthStateStore } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { sealedContext } from "./sealed-columns.ts";

const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);
const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const MARK = "s1.jwe.0.x.x.x";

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
    await expect(session.get(DID, { signal })).rejects.toMatchObject({ code: "store.deadline" });
    await expect(state.get("state-1", { signal })).rejects.toMatchObject({ code: "store.deadline" });
    await expect(session.del(DID, { signal })).rejects.toMatchObject({ code: "store.deadline" });
    await expect(state.del("state-1", { signal })).rejects.toMatchObject({ code: "store.deadline" });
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
    const jwe = await createJweSealer(other).sealJson(
      { verifier: "v" },
      sealedContext("app.oauth_state.jwe", "state-1"),
    );
    const { pool, counts } = countingPool([{ sealed: MARK, jwe }]);
    const state = createOAuthStateStore({ pool, sealer, log });
    await expect(state.get("state-1")).rejects.toMatchObject({ code: "store.unavailable" });
    expect(counts.ran).toBe(1); // the select only: no delete

    const sessionJwe = await createJweSealer(other).sealJson(
      { authMethod: { method: "none" } },
      sealedContext("app.oauth_session.jwe", DID),
    );
    const session = countingPool([{ sealed: MARK, jwe: sessionJwe }]);
    await expect(createOAuthSessionStore({ pool: session.pool, sealer, log }).get(DID)).rejects.toMatchObject({
      code: "store.unavailable",
    });
    expect(session.counts.ran).toBe(1);
  });

  // A wrong key under the right id fails just as a damaged value does, so neither is taken for damage.
  test("a_value_that_does_not_open_keeps_its_row_and_reads_as_unavailable", async () => {
    const wrong = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 9).toString("base64") } }));
    if (wrong === undefined) throw new Error("test keyring did not parse");
    const value = { authMethod: { method: "none" } };
    const jwe = await createJweSealer(wrong).sealJson(value, sealedContext("app.oauth_session.jwe", DID));
    for (const stored of [jwe, "not-a-token"]) {
      const { pool, counts } = countingPool([{ sealed: MARK, jwe: stored }]);
      await expect(createOAuthSessionStore({ pool, sealer, log }).get(DID)).rejects.toMatchObject({
        code: "store.unavailable",
      });
      expect(counts.ran).toBe(1); // the select only: no delete
    }
    // The key corrected, the same row opens.
    const { pool } = countingPool([{ sealed: MARK, jwe }]);
    expect(await createOAuthSessionStore({ pool, sealer: createJweSealer(wrong), log }).get(DID)).toEqual(value);
  });
});
