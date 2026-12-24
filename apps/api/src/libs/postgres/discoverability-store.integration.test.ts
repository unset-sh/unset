// The "Search and AI" choices (discoverability-store.ts, migration 20261202204000_discoverability) against real
// Postgres, connected as `backend`: no row is all off, all off deletes the row, the listing reads only who opted in,
// and the table's own checks hold the limits the domain checks first.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { DISCOVERABILITY_OFF } from "../../modules/profile/discoverability/discoverability.ts";
import { createDiscoverabilityStore } from "./discoverability-store.ts";
import type { Pool } from "./pool.ts";
import { signUpAs } from "./test-account.ts";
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
beforeEach(() => postgres.empty(database));

let next = 0;
const newDid = () =>
  `did:plc:${String(next++)
    .replace(/\d/g, (digit) => String.fromCharCode(97 + Number(digit)))
    .padStart(24, "z")}` as Did;
const rows = async (did: Did) =>
  postgres.sql(database, `SELECT count(*) FROM app.discoverability WHERE did = '${did}'`);

describe("discoverability store", () => {
  test("no row is all off, a save is read back, and all off deletes the row", async () => {
    const store = createDiscoverabilityStore(backend);
    const did = newDid();
    await signUpAs((sql) => postgres.sql(database, sql), asUser(did));
    expect(await store.get(did)).toEqual(DISCOVERABILITY_OFF);
    const chosen = { searchEngines: true, aiSearch: false, title: "Ann — notes", description: "" };
    await store.save(asUser(did), chosen);
    expect(await store.get(did)).toEqual(chosen);
    expect(await postgres.sql(database, `SELECT search_description IS NULL FROM app.discoverability`)).toContain("t");
    await store.save(asUser(did), { ...chosen, searchEngines: false, aiSearch: true, title: "", description: "A bio" });
    expect(await store.get(did)).toEqual({ searchEngines: false, aiSearch: true, title: "", description: "A bio" });
    await store.save(asUser(did), DISCOVERABILITY_OFF);
    expect(await rows(did)).toBe("0");
    expect(await store.get(did)).toEqual(DISCOVERABILITY_OFF);
  });

  test("the listing names only members who turned that kind on, in DID order, capped", async () => {
    const store = createDiscoverabilityStore(backend);
    const [a, b, c] = [newDid(), newDid(), newDid()];
    await signUpAs((sql) => postgres.sql(database, sql), asUser(a), asUser(b), asUser(c));
    await store.save(asUser(a), { searchEngines: true, aiSearch: true, title: "", description: "" });
    await store.save(asUser(b), { searchEngines: false, aiSearch: false, title: "Kept for later", description: "" });
    await store.save(asUser(c), { searchEngines: true, aiSearch: false, title: "", description: "" });
    const engines = await store.optedIn("search-engines", 100);
    expect(engines.filter((did) => [a, b, c].includes(did))).toEqual([a, c].toSorted());
    expect((await store.optedIn("ai-search", 100)).filter((did) => [a, b, c].includes(did))).toEqual([a]);
    expect(await store.optedIn("search-engines", 1)).toHaveLength(1);
  });

  test("the table refuses text past its limits, control characters, an empty override and a bad DID", async () => {
    const did = newDid();
    const insert = (title: string | null, description: string | null, who: string = did) =>
      backend`INSERT INTO app.discoverability (did, search_engines, ai_search, search_title, search_description, updated_at)
              VALUES (${who}, true, false, ${title}, ${description}, now())`;
    await expect(insert("x".repeat(71), null)).rejects.toThrow();
    await expect(insert(null, "x".repeat(201))).rejects.toThrow();
    await expect(insert("", null)).rejects.toThrow();
    await expect(insert("a\nb", null)).rejects.toThrow();
    await expect(insert(null, null, "did:example:x")).rejects.toThrow();
    // Code points, not bytes or UTF-16 units: 70 astral characters fit.
    await insert("😀".repeat(70), "é".repeat(200));
    expect(await rows(did)).toBe("1");
  });

  test("backend holds exactly the granted columns", async () => {
    const granted = await postgres.sql(
      database,
      `SELECT privilege_type || ':' || column_name FROM information_schema.column_privileges
        WHERE table_schema = 'app' AND table_name = 'discoverability' AND grantee = 'backend'
        ORDER BY 1`,
    );
    expect(granted.split("\n")).toEqual(
      [
        ...["did", "search_engines", "ai_search", "search_title", "search_description", "updated_at"].flatMap(
          (column) => [`INSERT:${column}`, `SELECT:${column}`],
        ),
        ...["search_engines", "ai_search", "search_title", "search_description", "updated_at"].map(
          (column) => `UPDATE:${column}`,
        ),
      ].toSorted(),
    );
    const table = await postgres.sql(
      database,
      `SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) FROM information_schema.table_privileges
        WHERE table_schema = 'app' AND table_name = 'discoverability' AND grantee = 'backend'`,
    );
    expect(table).toBe("DELETE");
  });
});
