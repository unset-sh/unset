// Changing who sees a profile: the member's page, the authorizer's copy of its level and the recorded change, which is in
// Postgres. The member's PDS and the levels stand in, and fail when a test says so.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { ReadAt } from "../shared/authz/index.ts";
import type { Did } from "../shared/identity/index.ts";
import { type Narrowing, WHOLE_PAGE } from "../shared/documents/narrowing.ts";
import type { Visibility } from "../shared/documents/visibility.ts";
import { createProfileVisibility, type PageStore } from "../modules/profile/operations.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOW = "2026-11-25T15:00:00.000Z";

const HELD: Narrowing = {
  card: WHOLE_PAGE,
  level: "only-me",
  ownLevel: null,
  withPage: false,
  version: crypto.randomUUID(),
  state: "moving",
  sourceCid: null,
  rev: null,
};

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

/**
 * A page store over one record, and an authorizer that remembers each level in order.
 * `landThenFail` stores the write, then answers as a lost response. `conflictWith` is the page another save left;
 * this save loses the swap. `rereadFails` is a load that works once, then cannot be repeated.
 */
function world(
  options: {
    stored?: unknown;
    saveFails?: boolean;
    landThenFail?: boolean;
    conflictWith?: unknown;
    rereadFails?: boolean;
    factFails?: (visibility: Visibility) => boolean;
    factFailsTimes?: number;
    clockFails?: boolean;
    /** Whether the member's account is active, asked anew each time; it always is unless given. */
    active?: () => Promise<boolean>;
  } = {},
) {
  let value: unknown = options.stored ?? null;
  let reads = 0;
  let factFailures = 0;
  const events: string[] = [];
  const store: PageStore = {
    latestCommit: async () => ({ ok: true, cid: "head" }),
    loadPage: async () => {
      reads += 1;
      events.push("page read");
      if (options.rereadFails === true && reads > 1) return { ok: false, failure: "pds_unreachable" };
      return { ok: true, value };
    },
    loadCard: async () => ({ ok: false, failure: "not_found" }),
    listRecords: async () => ({ ok: true, records: [] }),
    applyWrites: async (_did, [write]) => {
      if (options.saveFails) {
        events.push("write failed");
        return { ok: false, failure: "pds_unreachable" };
      }
      const record = write?.op === "delete" ? {} : (write?.record ?? {});
      if (options.landThenFail) {
        value = record;
        events.push(`page ${String(record.visibility)}`);
        events.push("write failed");
        return { ok: false, failure: "pds_unreachable" };
      }
      if ("conflictWith" in options) {
        value = options.conflictWith;
        events.push("write conflict");
        return { ok: false, failure: "conflict" };
      }
      value = record;
      events.push(`page ${String(record.visibility)}`);
      return { ok: true, records: [] };
    },
  };
  const narrowings = createPageNarrowings(pool);
  const visibility = createProfileVisibility({
    store,
    active: options.active ?? (async () => true),
    narrowings,
    facts: {
      readingNow: async () => {
        if (options.clockFails) throw new Error("postgres down");
        events.push("time asked");
        return NOW as ReadAt;
      },
      narrowProfileVisibility: async () => true,
      recordProfileVisibility: async (_did, level) => {
        if (options.factFails?.(level) || factFailures < (options.factFailsTimes ?? 0)) {
          factFailures += 1;
          events.push(`fact ${level} failed`);
          throw new Error("postgres down");
        }
        events.push(`fact ${level}`);
      },
    },
    now: () => NOW,
    pause: async () => undefined,
  });
  return {
    visibility,
    /** What was written, in order, without the times asked for. */
    get events() {
      return events.filter((event) => !["time asked", "page read"].includes(event));
    },
    order: events,
    value: () => value,
  };
}

describe("the time a level counts from", () => {
  test("is asked before the page is read, for a change, its retry and a sync alike", async () => {
    for (const work of [
      (w: ReturnType<typeof world>) => w.visibility.set(DID, "public"),
      (w: ReturnType<typeof world>) => w.visibility.set(DID, "only-me"),
      (w: ReturnType<typeof world>) => w.visibility.resume(DID, HELD),
      (w: ReturnType<typeof world>) => w.visibility.sync(DID),
    ]) {
      const w = world({ stored: { visibility: "signed-in", createdAt: NOW } });
      await work(w);
      expect(w.order.slice(0, 2)).toContain("time asked");
      expect(w.order.indexOf("time asked")).toBeLessThan(w.order.indexOf("page read"));
    }
  });

  test("that cannot be had records and writes nothing", async () => {
    const w = world({ clockFails: true });
    expect(await w.visibility.set(DID, "only-me")).toEqual({ ok: false, reason: "authorization_unavailable" });
    expect(await w.visibility.resume(DID, HELD)).toBe(false);
    expect(await w.visibility.sync(DID)).toBe(false);
    expect(w.order).toEqual([]);
  });
});

describe("changing who sees the profile", () => {
  test("a widening writes the page, then tells the authorizer", async () => {
    const w = world({ stored: { visibility: "owner-only", createdAt: NOW } });
    expect(await w.visibility.set(DID, "public")).toEqual({ ok: true, visibility: "public" });
    expect(w.events).toEqual(["page public", "fact public"]);
  });

  test.each([
    ["before it had the page's turn", 0],
    ["while the copies were taken away", 1],
  ] as const)(
    "a member whose account became inactive %s opens nothing, and is held as before",
    async (_when, asked) => {
      let left = asked;
      const w = world({ stored: { visibility: "owner-only", createdAt: NOW }, active: async () => left-- > 0 });
      for (const level of ["public", "signed-in"] as const) {
        left = asked;
        expect(await w.visibility.set(DID, level)).toEqual({ ok: false, reason: "inactive" });
        expect(await w.visibility.get(DID)).toMatchObject({ visibility: "owner-only" });
      }
      expect(w.events).toEqual([]);
    },
  );

  test("a widening waits for an answer on whether the account is active, and a narrowing needs none", async () => {
    const active = () => Promise.reject(new Error("postgres down"));
    const w = world({ stored: { visibility: "signed-in", createdAt: NOW }, active });
    expect(await w.visibility.set(DID, "public")).toEqual({ ok: false, reason: "authorization_unavailable" });
    expect(w.events).toEqual([]);
    expect(await w.visibility.set(DID, "owner-only")).toMatchObject({ ok: true, visibility: "owner-only" });
  });

  test("a narrowing tells the authorizer first, then writes the page", async () => {
    const w = world();
    expect(await w.visibility.set(DID, "owner-only")).toMatchObject({ ok: true, visibility: "owner-only" });
    expect(w.events).toEqual(["fact owner-only", "page owner-only"]);
  });

  test("a narrowing the authorizer cannot take writes nothing, and holds the page from then on", async () => {
    const w = world({ factFails: () => true });
    expect(await w.visibility.set(DID, "signed-in")).toMatchObject({ ok: false, reason: "authorization_unavailable" });
    expect(w.events).toEqual(["fact signed-in failed", "fact signed-in failed", "fact signed-in failed"]);
    expect(w.value()).toBeNull();
    expect(await w.visibility.get(DID)).toMatchObject({ visibility: "signed-in", unfinished: "moving" });
  });

  test.each([
    ["fails", { saveFails: true }, "pds_unreachable"],
    ["loses its answer", { landThenFail: true }, "pds_unreachable"],
    ["conflicts", { conflictWith: { visibility: "public", createdAt: NOW } }, "conflict"],
  ] as const)("a narrowing whose write %s never goes back to the wider level", async (_what, fault, reason) => {
    const w = world({ stored: { visibility: "public", createdAt: NOW }, ...fault });
    expect(await w.visibility.set(DID, "owner-only")).toMatchObject({ ok: false, reason });
    expect(w.events).not.toContain("fact public");
    expect(await w.visibility.get(DID)).toMatchObject({ visibility: "owner-only", unfinished: "moving" });
    expect(await w.visibility.sync(DID)).toBe(true);
    expect(w.events.at(-1)).toBe("fact owner-only");
  });

  test("only the member asking again lets more people back in", async () => {
    const options: Parameters<typeof world>[0] = { stored: { visibility: "public", createdAt: NOW }, saveFails: true };
    const w = world(options);
    await w.visibility.set(DID, "owner-only");
    expect(await w.visibility.set(DID, "public")).toMatchObject({ ok: false });
    expect(await w.visibility.get(DID)).toMatchObject({ visibility: "owner-only", unfinished: "conflict" });
    delete options.saveFails;
    expect(await w.visibility.set(DID, "public")).toEqual({ ok: true, visibility: "public" });
    expect(await w.visibility.get(DID)).toEqual({ ok: true, visibility: "public", chosen: true, stored: "public" });
  });

  test("a widening the authorizer cannot take leaves the profile as narrow as it was, and says so", async () => {
    const w = world({ stored: { visibility: "owner-only", createdAt: NOW }, factFails: (level) => level === "public" });
    expect(await w.visibility.set(DID, "public")).toEqual({ ok: false, reason: "authorization_unavailable" });
    expect(w.events).toEqual(["page public", "fact public failed", "fact public failed", "fact public failed"]);
  });

  test("a level the authorizer refuses once is written again until it lands", async () => {
    const w = world({ factFailsTimes: 2 });
    expect(await w.visibility.set(DID, "signed-in")).toMatchObject({ ok: true, visibility: "signed-in" });
    expect(w.events).toEqual(["fact signed-in failed", "fact signed-in failed", "fact signed-in", "page signed-in"]);
  });

  test("a reconcile records the level the page record holds, whatever the authorizer had", async () => {
    const w = world({ stored: { visibility: "owner-only", createdAt: NOW } });
    expect(await w.visibility.sync(DID)).toBe(true);
    expect(w.events).toEqual(["fact owner-only"]);
    const down = world({ stored: { visibility: "owner-only", createdAt: NOW }, factFails: () => true });
    expect(await down.visibility.sync(DID)).toBe(false);
    const unread = world({ rereadFails: true });
    await unread.visibility.get(DID);
    expect(await unread.visibility.sync(DID)).toBe(false);
    expect(unread.events).toEqual([]);
  });

  test("a stored page another client broke still takes a new level, its other fields kept", async () => {
    const w = world({ stored: { cards: "x", visibility: "owner-only", createdAt: NOW } });
    expect(await w.visibility.set(DID, "public")).toEqual({ ok: true, visibility: "public" });
    expect(w.value()).toMatchObject({ cards: "x", visibility: "public" });
  });

  test("reading answers the page's level, and whether the member ever chose one", async () => {
    expect(await world({ stored: { visibility: "signed-in" } }).visibility.get(DID)).toMatchObject({
      ok: true,
      visibility: "signed-in",
      chosen: true,
    });
    expect(await world({ stored: { cards: [] } }).visibility.get(DID)).toMatchObject({
      ok: true,
      visibility: "public",
      chosen: false,
    });
  });
});
