// rewrapColumn over an in-memory column: values move to the active key in batches, a value whose key is gone is
// counted and left, and a row changed between the read and the write is left to the writer.
import { describe, expect, test } from "bun:test";
import { sealContext } from "./context.ts";
import { type Keyring, parseKeyring } from "./keyring.ts";
import { createJweSealer, jweUnder } from "./jwe.ts";
import { type RewrapStore, resealColumn, rewrapColumn, sealedUnder } from "./rewrap-column.ts";
import { createSealer } from "./sealer.ts";

const key = (fill: number): string => Buffer.alloc(32, fill).toString("base64");
const keyring = (active: string, keys: Record<string, string>): Keyring =>
  parseKeyring(JSON.stringify({ active, keys })) as Keyring;
const context = (row: string) => sealContext("app.oauth_state.sealed", row);

function memory(
  rows: Map<string, string>,
  beforeSwap: (key: string) => void = () => undefined,
  under: (kid: string) => string = sealedUnder,
): RewrapStore {
  const stale = (active: string) => [...rows].filter(([, value]) => !value.startsWith(under(active)));
  return {
    stale: (active, after, limit) =>
      Promise.resolve(
        stale(active)
          .filter(([row]) => row > after)
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit)
          .map(([row, value]) => ({ key: row, value })),
      ),
    swap: (row, next) => {
      beforeSwap(row.key);
      if (rows.get(row.key) !== row.value) return Promise.resolve(false);
      rows.set(row.key, next);
      return Promise.resolve(true);
    },
    left: (active) => Promise.resolve(stale(active).length),
  };
}

describe("rewrapColumn", () => {
  const old = createSealer(keyring("a", { a: key(1) }));
  const both = keyring("b", { a: key(1), b: key(2) });

  test("moves every value to the active key across batches, and the new key alone opens them", async () => {
    const rows = new Map(Array.from({ length: 5 }, (_, n) => [`r${n}`, old.seal(Buffer.from([n]), context(`r${n}`))]));

    const counts = await rewrapColumn(memory(rows), createSealer(both), "b", 2);

    expect(counts).toEqual({ rewrapped: new Map([["a", 5]]), failed: new Map(), raced: 0, left: 0 });
    const onlyB = createSealer(keyring("b", { b: key(2) }));
    for (const [row, value] of rows) expect([...onlyB.unseal(value, context(row))]).toEqual([Number(row.slice(1))]);
  });

  test("a value under a key the keyring lacks, or not a value at all, is counted and left", async () => {
    const orphan = createSealer(keyring("c", { c: key(3) })).seal(Buffer.from("x"), context("r1"));
    const rows = new Map([
      ["r1", orphan],
      ["r2", "not sealed"],
    ]);

    const counts = await rewrapColumn(memory(rows), createSealer(both), "b");

    expect(counts).toEqual({
      rewrapped: new Map(),
      failed: new Map([
        ["c", 1],
        ["?", 1],
      ]),
      raced: 0,
      left: 2,
    });
    expect(rows.get("r1")).toBe(orphan);
  });

  test("a row another writer changed after the read keeps that writer's value", async () => {
    const fresh = createSealer(both);
    const rows = new Map([["r1", old.seal(Buffer.from("x"), context("r1"))]]);
    const written = fresh.seal(Buffer.from("y"), context("r1"));

    const counts = await rewrapColumn(
      memory(rows, (row) => rows.set(row, written)),
      fresh,
      "b",
    );

    expect(counts.raced).toBe(1);
    expect(counts.left).toBe(0);
    expect(rows.get("r1")).toBe(written);
  });
});

describe("resealColumn", () => {
  const both = keyring("b", { a: key(1), b: key(2) });

  test("moves s1 values and JWEs under an old key to JWEs under the active key, which alone opens them", async () => {
    const s1 = createSealer(keyring("a", { a: key(1) }));
    const jwe = createJweSealer(keyring("a", { a: key(1) }));
    const rows = new Map<string, string>([
      ["r0", s1.seal(Buffer.from([0]), context("r0"))],
      ["r1", await jwe.seal(Buffer.from([1]), context("r1"))],
      ["r2", s1.seal(Buffer.from([2]), context("r2"))],
    ]);

    const counts = await resealColumn(memory(rows, undefined, jweUnder), createJweSealer(both), context, "b", 2);

    expect(counts).toEqual({ rewrapped: new Map([["a", 3]]), failed: new Map(), raced: 0, left: 0 });
    const onlyB = createJweSealer(keyring("b", { b: key(2) }));
    for (const [row, value] of rows)
      expect([...(await onlyB.unseal(value, context(row)))]).toEqual([Number(row.slice(1))]);
  });

  test("a row key no context can be made of is counted and the run goes on", async () => {
    const s1 = createSealer(keyring("a", { a: key(1) }));
    const rows = new Map([
      ["r1", s1.seal(Buffer.from([1]), context("r1"))],
      ["r|2", "s1.a.x.y.z.w"],
      ["r3", s1.seal(Buffer.from([3]), context("r3"))],
    ]);

    const counts = await resealColumn(memory(rows, undefined, jweUnder), createJweSealer(both), context, "b");

    expect(counts).toEqual({ rewrapped: new Map([["a", 2]]), failed: new Map([["a", 1]]), raced: 0, left: 1 });
  });

  test("a value moved to another row, under a missing key or not sealed is counted and left", async () => {
    const s1 = createSealer(keyring("a", { a: key(1) }));
    const orphan = await createJweSealer(keyring("c", { c: key(3) })).seal(Buffer.from("x"), context("r1"));
    const moved = s1.seal(Buffer.from("x"), context("elsewhere"));
    const rows = new Map([
      ["r1", orphan],
      ["r2", moved],
      ["r3", "not sealed"],
    ]);

    const counts = await resealColumn(memory(rows, undefined, jweUnder), createJweSealer(both), context, "b");

    expect(counts).toEqual({
      rewrapped: new Map(),
      failed: new Map([
        ["c", 1],
        ["a", 1],
        ["?", 1],
      ]),
      raced: 0,
      left: 3,
    });
    expect(rows.get("r2")).toBe(moved);
  });
});
