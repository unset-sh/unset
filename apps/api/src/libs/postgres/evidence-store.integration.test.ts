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
    // Of a package it reads and changes only whether its match is still to be reported.
    for (const column of ["manifest", "notified_at", "held_until"])
      expect(await refused(() => backend.unsafe(`SELECT ${column} FROM evidence.package`))).toBe(true);
    expect(await refused(() => backend`UPDATE evidence.package SET sealed = sealed`)).toBe(true);
    expect(await refused(() => backend`UPDATE evidence.package SET held_until = NULL`)).toBe(true);
    expect((await createEvidenceStore(backend).unreported()).count).toBe(0);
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
      ["as the group|open", "court order|held", "reported to police|notified", "mistake|dismiss_attempt"]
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

  /** Sets a package's dates as they would stand later: `notified` and `held` are SQL for the time, or NULL. */
  const dated = (id: string, notified: string, held: string) =>
    postgres.sql(
      database,
      `UPDATE evidence.package SET notified_at = ${notified}, held_until = ${held} WHERE id = '${id}'`,
    );
  const heldUntil = (id: string) =>
    postgres.sql(database, `SELECT held_until::text FROM evidence.package WHERE id = '${id}'`);
  const isKept = async (id: string) =>
    (await postgres.sql(database, `SELECT count(*) FROM evidence.package WHERE id = '${id}'`)) === "1";
  /**
   * What `statement` of the other reader answers when it starts while `first` is not committed yet: `first` commits once
   * the other waits for it or has answered, and `meanwhile` is done.
   */
  const overtakenBy = async (
    first: (tx: SQL) => Promise<unknown>,
    statement: string,
    meanwhile: () => Promise<unknown> = () => Promise.resolve(),
  ) => {
    const { later } = await reader.begin(async (tx) => {
      await first(tx);
      let answered = false;
      const later = other
        .unsafe<{ done: boolean }[]>(`SELECT evidence.${statement} AS done`)
        .execute()
        .finally(() => (answered = true));
      const waiting = `SELECT count(*) FROM pg_stat_activity WHERE datname = '${database}' AND wait_event_type = 'Lock'`;
      while (!answered && (await postgres.sql(database, waiting)) === "0");
      await meanwhile();
      return { later };
    });
    return (await later)[0]?.done;
  };

  test("a_package_a_court_order_holds_is_not_dismissed_before_the_orders_date", async () => {
    const [held, past, overtaken] = [await keep(), await keep(), await keep()];
    await change(`hold('${held}', now() + interval '1 day', 'court order')`);
    expect(await change(`dismiss('${held}', 'not a match on review')`)).toBe(false);
    expect(await isKept(held)).toBe(true);
    await dated(past, "NULL", "now() - interval '1 second'");
    expect(await change(`dismiss('${past}', 'not a match on review')`)).toBe(true);
    // An order recorded while the dismissal waits for the same package counts.
    expect(
      await overtakenBy(
        (tx) => tx`SELECT evidence.hold(${overtaken}::uuid, now() + interval '1 day', 'court order')`,
        `dismiss('${overtaken}', 'not a match on review')`,
      ),
    ).toBe(false);
    expect(await isKept(overtaken)).toBe(true);
  });

  test("a_hold_is_only_ever_made_longer", async () => {
    const id = await keep();
    expect(await change(`hold('${id}', now() + interval '10 days', 'court order')`)).toBe(true);
    const until = await heldUntil(id);
    for (const other of [
      "now() + interval '9 days'",
      "now() - interval '1 day'",
      "NULL",
      "'infinity'",
      "'-infinity'",
      `'${until}'`,
    ])
      expect([other, await change(`hold('${id}', ${other}, 'another date')`)]).toEqual([other, false]);
    expect(await heldUntil(id)).toBe(until);
    expect(await change(`hold('${id}', now() + interval '11 days', 'extended')`)).toBe(true);
    const longer = await heldUntil(id);
    expect(longer).not.toBe(until);
    // The first order's date passed: a later order can hold it again, as it was never notified.
    await dated(id, "NULL", "now() - interval '1 day'");
    for (const other of ["now() - interval '1 hour'", "NULL"])
      expect(await change(`hold('${id}', ${other}, 'another date')`)).toBe(false);
    expect(await change(`hold('${id}', now() + interval '1 day', 'a second order')`)).toBe(true);
    // Of two at once the shorter one, waiting, finds the longer one there.
    expect(
      await overtakenBy(
        (tx) => tx`SELECT evidence.hold(${id}::uuid, now() + interval '20 days', 'longer')`,
        `hold('${id}', now() + interval '15 days', 'shorter')`,
      ),
    ).toBe(false);
  });

  test("a_package_past_its_time_is_neither_held_nor_read_again_while_it_waits_for_the_sweep", async () => {
    const PAST = [
      ["now() - interval '22 days'", "NULL"],
      ["now() - interval '60 days'", "now() - interval '1 minute'"],
    ] as const;
    for (const [notified, held] of PAST) {
      const id = await keep();
      const line = await ask(id);
      expect(await read(line)).toEqual([{ sealed: SEALED }]);
      await dated(id, notified, held);
      expect(await change(`hold('${id}', now() + interval '1 year', 'late order')`)).toBe(false);
      expect(await change(`mark_notified('${id}', 'again')`)).toBe(false);
      expect(await change(`dismiss('${id}', 'late')`)).toBe(false);
      expect(await read(line)).toEqual([]);
      expect(await createEvidenceStore(backend).expire()).toBe(1);
      expect(await isKept(id)).toBe(false);
    }
  });

  test("a_hold_that_waited_until_the_package_was_past_its_time_is_refused", async () => {
    const [ends, swept] = [await keep(), await keep()];
    // Its 21 days end while the hold waits for the row: the clock is read after the wait.
    await dated(ends, "now() - interval '21 days' + interval '1 second'", "NULL");
    expect(
      await overtakenBy(
        (tx) => tx`SELECT evidence.dismiss(${ends}::uuid, 'takes the row')`,
        `hold('${ends}', now() + interval '1 year', 'late order')`,
        async () => {
          const over = `SELECT notified_at <= clock_timestamp() - interval '21 days' FROM evidence.package WHERE id = '${ends}'`;
          while ((await postgres.sql(database, over)) !== "t");
        },
      ),
    ).toBe(false);
    expect(await createEvidenceStore(backend).expire()).toBe(1);
    expect(
      await overtakenBy(
        (tx) => tx`SELECT evidence.dismiss(${swept}::uuid, 'not a match on review')`,
        `hold('${swept}', now() + interval '1 year', 'late order')`,
      ),
    ).toBe(false);
  });

  test("a_read_that_waited_until_its_10_minutes_were_over_gives_nothing", async () => {
    const id = await keep();
    const line = await ask(id);
    await postgres.sql(
      database,
      `UPDATE evidence.access SET at = clock_timestamp() - interval '10 minutes' + interval '1 second' WHERE id = ${line}`,
    );
    const { later } = await other.begin(async (tx) => {
      await tx`SELECT evidence.hold(${id}::uuid, now() + interval '1 day', 'takes the row')`;
      let failed = false;
      const later = read(line).then(
        () => "read",
        (error: Error) => ((failed = true), error.message),
      );
      const waiting = `SELECT count(*) FROM pg_stat_activity WHERE datname = '${database}' AND wait_event_type = 'Lock'`;
      while (!failed && (await postgres.sql(database, waiting)) === "0");
      expect(failed).toBe(false);
      const over = `SELECT at <= clock_timestamp() - interval '10 minutes' FROM evidence.access WHERE id = ${line}`;
      while ((await postgres.sql(database, over)) !== "t");
      return { later };
    });
    expect(await later).toContain("no line of yours from the last 10 minutes");
  });

  test("21_days_are_504_hours_in_every_time_zone", async () => {
    const id = await keep();
    // A zone whose clocks went forward ten days ago: 21 days of its calendar are 503 hours.
    const day = (offset: number) => {
      const date = new Date(Date.now() + offset * 86_400_000);
      return (
        Math.floor((Date.UTC(2025, date.getUTCMonth(), date.getUTCDate()) - Date.UTC(2025, 0, 1)) / 86_400_000) + 1
      );
    };
    const zones = ["UTC", `AAA0BBB-1,J${day(-10)}/0,J${day(100)}/0`];
    for (const zone of zones)
      for (const [hours, over] of [
        [503.5, "false"],
        [504.5, "true"],
      ] as const) {
        await dated(id, `now() - make_interval(secs => ${hours * 3600})`, "NULL");
        const answer = await postgres.sql(
          database,
          `SET TimeZone = '${zone}'; SELECT evidence.is_over(p) FROM evidence.package p WHERE id = '${id}'`,
        );
        expect([zone, hours, answer.trim()]).toEqual([zone, hours, over]);
      }
    // Nothing is left for the sweeps of the tests beside this one.
    expect(await createEvidenceStore(backend).expire()).toBe(1);
  });

  test("the_sweep_passes_over_a_package_in_use_and_takes_it_the_next_time", async () => {
    const [used, free] = [await keep(), await keep()];
    const line = await ask(used);
    const soon = "clock_timestamp() - interval '504 hours' + interval '1 second'";
    await dated(used, soon, "NULL");
    await dated(free, "now() - interval '22 days'", "NULL");
    await reader.begin(async (tx) => {
      expect(await tx`SELECT sealed FROM evidence.read(${line}::bigint)`).toHaveLength(1);
      const over = `SELECT notified_at <= clock_timestamp() - interval '504 hours' FROM evidence.package WHERE id = '${used}'`;
      while ((await postgres.sql(database, over)) !== "t");
      expect(await createEvidenceStore(backend).expire()).toBe(1);
      expect([await isKept(used), await isKept(free)]).toEqual([true, false]);
    });
    expect(await createEvidenceStore(backend).expire()).toBe(1);
    expect(await isKept(used)).toBe(false);
  });

  test("the_sweep_destroys_more_than_one_batch", async () => {
    await postgres.sql(
      database,
      `INSERT INTO evidence.package (id, sealed, manifest, notified_at)
       SELECT gen_random_uuid(), '${SEALED}', '{}', now() - interval '22 days' FROM generate_series(1, 120)`,
    );
    expect(await createEvidenceStore(backend).expire()).toBe(120);
  });

  test("a_date_more_than_5_years_away_is_held_only_when_that_is_said", async () => {
    const id = await keep();
    expect(await change(`hold('${id}', now() + interval '6 years', 'court order')`)).toBe(false);
    expect(await linesOf(id)).toBe(`${READER}|court order|hold_attempt`);
    expect(await change(`hold('${id}', now() + interval '4 years', 'court order')`)).toBe(true);
    expect(await change(`hold('${id}', now() + interval '6 years', 'court order', beyond_five_years => true)`)).toBe(
      true,
    );
  });

  test("the_log_names_what_changed_nothing_as_an_attempt", async () => {
    const id = await keep();
    const nowhere = randomUUID();
    const calls = [
      [`dismiss('${nowhere}', 'r')`, "dismiss_attempt"],
      [`mark_notified('${nowhere}', 'r')`, "notify_attempt"],
      [`hold('${nowhere}', now() + interval '1 day', 'r')`, "hold_attempt"],
      [`hold('${id}', NULL, 'r')`, "hold_attempt"],
      [`hold('${id}', now() + interval '1 day', 'r')`, "held"],
      [`dismiss('${id}', 'r')`, "dismiss_attempt"],
      [`mark_notified('${id}', 'r')`, "notified"],
      [`mark_notified('${id}', 'r')`, "notify_attempt"],
    ] as const;
    for (const [call, action] of calls) {
      expect(await change(call)).toBe(!action.endsWith("_attempt"));
      const last = await postgres.sql(
        database,
        "SELECT who || '|' || action FROM evidence.access ORDER BY id DESC LIMIT 1",
      );
      expect([call, last]).toEqual([call, `${READER}|${action}`]);
    }
    const other = await keep();
    expect(await change(`dismiss('${other}', 'r')`)).toBe(true);
    expect(await linesOf(other)).toBe(`${READER}|r|dismissed`);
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
