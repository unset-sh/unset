// The evidence store against real Postgres: `backend` writes a package and can never read it, a reader, who
// connects with a login of their own, gets one only for a log line that is committed, and retention destroys a package 21 days after the notification unless
// a court order holds it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { SQL } from "bun";
import { createEvidenceStore } from "./evidence-store.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;
/** Two people who answer police requests, each connected with their own login in the `evidence_reader` group. */
let reader: SQL;
let other: SQL;
let READER: string;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend", 4);
  const logins = await postgres.rolesOfItsOwn(["reader", "other"]);
  const connected = logins.map(async (username) => {
    const password = randomBytes(24).toString("hex");
    await postgres.sql(
      database,
      `ALTER ROLE ${username} PASSWORD '${password}'; GRANT evidence_reader TO ${username};
       GRANT CONNECT ON DATABASE ${database} TO ${username}`,
    );
    const { host: hostname, port } = postgres;
    return new SQL({ adapter: "postgres", hostname, port, database, username, password, max: 1, tls: false });
  });
  [reader, other] = (await Promise.all(connected)) as [SQL, SQL];
  READER = logins[0] ?? "";
});
afterAll(async () => {
  await reader?.close();
  await other?.close();
  await postgres?.stop();
});

const SEALED = `b1.${"A".repeat(43)}.${"B".repeat(16)}.CCCC`;
const manifest = (id: string) => ({
  v: 1,
  id,
  kind: "picture_match",
  sealedAt: "2026-12-10T00:00:00.000Z",
  sealed: "0",
  items: {},
});
const keep = async () => {
  const id = randomUUID();
  await createEvidenceStore(backend).keep({ id, sealed: SEALED, manifest: manifest(id) as never });
  return id;
};
const ask = async (id: string, reason = "production order 1", as = reader) =>
  ((await as`SELECT evidence.ask(${id}::uuid, ${reason}) AS line`) as { line: string }[])[0]?.line ?? "";
const read = async (line: string, as = reader) =>
  (await as`SELECT sealed FROM evidence.read(${line}::bigint)`) as { sealed: string }[];
const change = async (call: string) =>
  ((await reader.unsafe(`SELECT evidence.${call} AS done`)) as { done: boolean }[])[0]?.done;
const linesOf = (id: string) =>
  postgres.sql(
    database,
    `SELECT who || '|' || reason || '|' || action FROM evidence.access WHERE package_id = '${id}' ORDER BY id`,
  );
/** What the reader learns inside a transaction that is then rolled back. */
const rolledBack = async (work: (tx: SQL) => Promise<unknown>) => {
  let learned: unknown;
  const undo = new Error("rolled back");
  await reader
    .begin(async (tx) => {
      learned = await work(tx as unknown as SQL).catch((error: Error) => error.message);
      throw undo;
    })
    .catch((error: unknown) => {
      if (error !== undo && learned === undefined) throw error;
    });
  return learned;
};
const refused = async (run: () => Promise<unknown>) => {
  try {
    await run();
    return false;
  } catch {
    return true;
  }
};

describe("evidence store", () => {
  test("backend_writes_a_package_and_cannot_read_change_or_open_one", async () => {
    const id = await keep();
    expect(await postgres.sql(database, `SELECT count(*) FROM evidence.package WHERE id = '${id}'`)).toBe("1");
    expect(await refused(() => backend`SELECT sealed FROM evidence.package`)).toBe(true);
    expect(await refused(() => backend`UPDATE evidence.package SET notified_at = now()`)).toBe(true);
    expect(await refused(() => backend`DELETE FROM evidence.package`)).toBe(true);
    expect(await refused(() => backend`SELECT * FROM evidence.access`)).toBe(true);
    expect(await refused(() => backend`SELECT * FROM evidence.open(${id}::uuid, 'x', 'y')`)).toBe(true);
    expect(await refused(() => backend`SELECT evidence.ask(${id}::uuid, 'y')`)).toBe(true);
    expect(await refused(() => backend`SELECT * FROM evidence.read(1::bigint)`)).toBe(true);
    expect(await refused(() => backend`SELECT evidence.note(${id}::uuid, 'y', 'open')`)).toBe(true);
    expect(await refused(() => backend`SELECT evidence.dismiss(${id}::uuid, 'x', 'y')`)).toBe(true);
    expect(await refused(() => backend`SELECT evidence.log(${id}::uuid, 'x', 'y', 'open')`)).toBe(true);
    expect(
      await refused(
        () => backend`INSERT INTO evidence.package (id, sealed, manifest) VALUES (${randomUUID()}, 'plain text', '{}')`,
      ),
    ).toBe(true);
  });

  test("a_reader_who_rolls_back_has_read_nothing", async () => {
    const id = await keep();
    const NOT_YET = "commit evidence.ask before reading";
    expect(await rolledBack(async (tx) => read(await ask(id, "x", tx), tx))).toBe(NOT_YET);
    expect(
      await rolledBack(async (tx) => {
        await tx.unsafe("SAVEPOINT here");
        const line = await ask(id, "x", tx);
        await tx.unsafe("RELEASE SAVEPOINT here");
        return read(line, tx);
      }),
    ).toBe(NOT_YET);
    // In one statement the line is not there yet, whichever part runs first.
    expect(
      await rolledBack(
        (tx) => tx`SELECT r.sealed FROM evidence.ask(${id}::uuid, 'x') AS line, evidence.read(line) AS r`,
      ),
    ).toBe(NOT_YET);
    // The way there was before 2026-12-23.
    expect(await rolledBack((tx) => tx`SELECT sealed FROM evidence.open(${id}::uuid, 'someone', 'x')`)).toContain(
      "permission denied",
    );
    expect(await linesOf(id)).toBe("");
  });

  test("a_reader_reads_for_a_committed_line_that_a_later_rollback_leaves", async () => {
    const id = await keep();
    const line = await ask(id);
    expect(await rolledBack((tx) => read(line, tx))).toEqual([{ sealed: SEALED }]);
    expect(await linesOf(id)).toBe(`${READER}|production order 1|open`);
  });

  test("the_name_in_the_log_is_the_login_whatever_role_the_reader_takes", async () => {
    const id = await keep();
    await reader.begin(async (tx) => {
      await tx.unsafe("SET LOCAL ROLE evidence_reader");
      await tx`SELECT evidence.ask(${id}::uuid, 'as the group')`;
    });
    await change(`hold('${id}', now() + interval '1 day', 'court order')`);
    await change(`mark_notified('${id}', 'reported to police')`);
    await change(`dismiss('${id}', 'mistake')`);
    expect(await linesOf(id)).toBe(
      ["as the group|open", "court order|held", "reported to police|notified", "mistake|dismissed"]
        .map((rest) => `${READER}|${rest}`)
        .join("\n"),
    );
    for (const old of [
      "mark_notified(%, 'Someone', 'x')",
      "hold(%, now(), 'Someone', 'x')",
      "dismiss(%, 'Someone', 'x')",
    ])
      expect(await refused(() => change(old.replace("%", `'${id}'`)))).toBe(true);
  });

  test("a_line_is_for_its_own_writer_its_own_package_and_ten_minutes", async () => {
    const id = await keep();
    const line = await ask(id);
    expect(await refused(() => read(line, other))).toBe(true);
    expect(await read(await ask(id, "their own", other), other)).toEqual([{ sealed: SEALED }]);
    expect(await read(await ask(randomUUID()))).toEqual([]);
    await change(`hold('${id}', now() + interval '1 day', 'court order')`);
    const held = await postgres.sql(database, `SELECT max(id) FROM evidence.access WHERE package_id = '${id}'`);
    expect(await refused(() => read(held))).toBe(true);
    const old = (minutes: number) =>
      postgres.sql(
        database,
        `UPDATE evidence.access SET at = now() - interval '${minutes} minutes' WHERE id = ${line}`,
      );
    await old(9);
    expect(await read(line)).toEqual([{ sealed: SEALED }]);
    await old(11);
    expect(await refused(() => read(line))).toBe(true);
  });

  test("a_reader_cannot_reach_the_tables_or_write_a_line_by_hand", async () => {
    const id = await keep();
    for (const statement of [
      "SELECT sealed FROM evidence.package",
      "SELECT * FROM evidence.access",
      "DELETE FROM evidence.access",
      "UPDATE evidence.access SET who = 'x'",
      `INSERT INTO evidence.access (package_id, who, reason, action) VALUES ('${id}', 'x', 'y', 'open')`,
      `SELECT evidence.note('${id}', 'y', 'open')`,
      `SELECT evidence.log('${id}', 'x', 'y', 'open')`,
    ])
      expect(await refused(() => reader.unsafe(statement)), statement).toBe(true);
  });

  test("retention_destroys_21_days_after_notification_unless_held", async () => {
    const [old, held, fresh, never] = [await keep(), await keep(), await keep(), await keep()];
    await change(`mark_notified('${old}', 'reported to police')`);
    await change(`mark_notified('${held}', 'reported to police')`);
    await change(`mark_notified('${fresh}', 'reported to police')`);
    await change(`hold('${held}', now() + interval '1 year', 'court order')`);
    await postgres.sql(
      database,
      `UPDATE evidence.package SET notified_at = now() - interval '22 days' WHERE id IN ('${old}', '${held}')`,
    );
    expect(await read(await ask(old, "late request"))).toEqual([]);
    expect(await read(await ask(held, "late request"))).toEqual([{ sealed: SEALED }]);
    expect(await createEvidenceStore(backend).expire()).toBe(1);
    const left = await postgres.sql(
      database,
      `SELECT id FROM evidence.package WHERE id IN ('${old}', '${held}', '${fresh}', '${never}') ORDER BY id`,
    );
    expect(left.split("\n").sort()).toEqual([held, fresh, never].sort());
    expect(
      await postgres.sql(
        database,
        `SELECT action FROM evidence.access WHERE package_id = '${old}' ORDER BY id DESC LIMIT 1`,
      ),
    ).toBe("destroyed");
  });

  test("a_package_never_notified_is_destroyed_on_dismissal_and_a_notified_one_is_not", async () => {
    const [dismissed, notified] = [await keep(), await keep()];
    await change(`mark_notified('${notified}', 'reported to police')`);
    expect(await change(`dismiss('${dismissed}', 'not a match on review')`)).toBe(true);
    expect(await change(`dismiss('${notified}', 'mistake')`)).toBe(false);
    expect(
      await postgres.sql(database, `SELECT count(*) FROM evidence.package WHERE id IN ('${dismissed}', '${notified}')`),
    ).toBe("1");
  });

  test("a_package_a_court_order_holds_is_not_dismissed_before_the_orders_date", async () => {
    const [held, past, overtaken] = [await keep(), await keep(), await keep()];
    await change(`hold('${held}', now() + interval '1 day', 'court order')`);
    expect(await change(`dismiss('${held}', 'not a match on review')`)).toBe(false);
    expect(await linesOf(held)).toBe(`${READER}|court order|held\n${READER}|not a match on review|dismissed`);
    await change(`hold('${past}', now() - interval '1 second', 'court order')`);
    expect(await change(`dismiss('${past}', 'not a match on review')`)).toBe(true);
    // An order recorded while the dismissal waits for the same package counts.
    const dismissal = await reader.begin(async (tx) => {
      await tx`SELECT evidence.hold(${overtaken}::uuid, now() + interval '1 day', 'court order')`;
      const later = other<
        { done: boolean }[]
      >`SELECT evidence.dismiss(${overtaken}::uuid, 'not a match on review') AS done`.execute();
      const waiting = `SELECT count(*) FROM pg_stat_activity WHERE datname = '${database}' AND wait_event_type = 'Lock'`;
      while ((await postgres.sql(database, waiting)) === "0");
      return { later };
    });
    expect((await dismissal.later)[0]).toEqual({ done: false });
    expect(
      await postgres.sql(database, `SELECT count(*) FROM evidence.package WHERE id IN ('${held}', '${overtaken}')`),
    ).toBe("2");
  });

  test("a_package_waiting_over_7_days_for_review_is_counted_and_kept", async () => {
    const store = createEvidenceStore(backend);
    const before = await store.stale();
    const [waiting, notified, fresh] = [await keep(), await keep(), await keep()];
    await postgres.sql(
      database,
      `UPDATE evidence.package SET created_at = now() - interval '8 days' WHERE id IN ('${waiting}', '${notified}');
       UPDATE evidence.package SET notified_at = now() WHERE id = '${notified}'`,
    );
    expect(await store.stale()).toBe(before + 1);
    await store.expire();
    expect(
      await postgres.sql(
        database,
        `SELECT count(*) FROM evidence.package WHERE id IN ('${waiting}', '${notified}', '${fresh}')`,
      ),
    ).toBe("3");
  });
});
