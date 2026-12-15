// The evidence store against real Postgres: `backend` writes a package and can never read it, the reader group opens
// one only through a function that logs first, and retention destroys a package 21 days after the notification unless
// a court order holds it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createEvidenceStore } from "./evidence-store.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend", 4);
});
afterAll(() => postgres.stop());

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
const asReader = (statement: string) => postgres.sql(database, `SET ROLE evidence_reader; ${statement}`);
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
    expect(await refused(() => backend`SELECT evidence.dismiss(${id}::uuid, 'x', 'y')`)).toBe(true);
    expect(await refused(() => backend`SELECT evidence.log(${id}::uuid, 'x', 'y', 'open')`)).toBe(true);
    expect(
      await refused(
        () => backend`INSERT INTO evidence.package (id, sealed, manifest) VALUES (${randomUUID()}, 'plain text', '{}')`,
      ),
    ).toBe(true);
  });

  test("the_reader_opens_only_through_the_logged_function", async () => {
    const id = await keep();
    expect(await refused(() => asReader(`SELECT sealed FROM evidence.package`))).toBe(true);
    expect(await asReader(`SELECT sealed FROM evidence.open('${id}', 'Alex', 'production order 1')`)).toContain(SEALED);
    expect(
      await postgres.sql(
        database,
        `SELECT who || '|' || reason || '|' || action FROM evidence.access WHERE package_id = '${id}'`,
      ),
    ).toBe("Alex|production order 1|open");
  });

  test("retention_destroys_21_days_after_notification_unless_held", async () => {
    const [old, held, fresh, never] = [await keep(), await keep(), await keep(), await keep()];
    await asReader(`SELECT evidence.mark_notified('${old}', 'Alex', 'reported to police')`);
    await asReader(`SELECT evidence.mark_notified('${held}', 'Alex', 'reported to police')`);
    await asReader(`SELECT evidence.mark_notified('${fresh}', 'Alex', 'reported to police')`);
    await asReader(`SELECT evidence.hold('${held}', now() + interval '1 year', 'Alex', 'court order')`);
    await postgres.sql(
      database,
      `UPDATE evidence.package SET notified_at = now() - interval '22 days' WHERE id IN ('${old}', '${held}')`,
    );
    expect((await asReader(`SELECT sealed FROM evidence.open('${old}', 'Alex', 'late request')`)).trim()).toBe("");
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
    await asReader(`SELECT evidence.mark_notified('${notified}', 'Alex', 'reported to police')`);
    expect(await asReader(`SELECT evidence.dismiss('${dismissed}', 'Alex', 'not a match on review')`)).toContain("t");
    expect(await asReader(`SELECT evidence.dismiss('${notified}', 'Alex', 'mistake')`)).toContain("f");
    expect(
      await postgres.sql(database, `SELECT count(*) FROM evidence.package WHERE id IN ('${dismissed}', '${notified}')`),
    ).toBe("1");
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
