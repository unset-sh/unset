// Moves every value of one sealed column onto the active key, so an old key can be retired. The caller's store reads
// rows not yet under the active key in batches and writes a row back only if it still holds the value read, so a
// concurrent write wins. No plaintext is produced; counts are by key id only, never a value or a row key.
import type { SealContext } from "./context.ts";
import { SealError } from "./error.ts";
import { type JweSealer, jweKid } from "./jwe.ts";
import type { Sealer } from "./sealer.ts";

export const REWRAP_BATCH = 500;

export type SealedRow = { readonly key: string; readonly value: string };

/** One sealed column, as the app that owns it reads and writes it. */
export type RewrapStore = {
  /** Up to `limit` rows whose value is not under `active`, with a row key after `after`, in row key order. */
  stale(active: string, after: string, limit: number): Promise<readonly SealedRow[]>;
  /** Writes `next` where the row still holds `value`; false when it no longer does. */
  swap(row: SealedRow, next: string): Promise<boolean>;
  /** How many values are not under `active`. */
  left(active: string): Promise<number>;
};

export type RewrapCounts = {
  /** Values moved to the active key, by the key id they were under. */
  readonly rewrapped: ReadonlyMap<string, number>;
  /** Values that did not open, by the key id they name (`?` when unreadable): their key is missing or they are damaged. */
  readonly failed: ReadonlyMap<string, number>;
  /** Values another writer replaced between the read and the write; that writer sealed under the active key. */
  readonly raced: number;
  /** Values still not under the active key after the run. A key id is retired only once this is zero. */
  readonly left: number;
};

const add = (counts: Map<string, number>, kid: string) => counts.set(kid, (counts.get(kid) ?? 0) + 1);

const kidOf = (value: string): string => {
  const parts = value.split(".");
  return parts[0] === "s1" && parts.length === 6 ? (parts[1] ?? "?") : (jweKid(value) ?? "?");
};

/** The `s1.<kid>.` prefix every value under `kid` starts with. */
export const sealedUnder = (kid: string): string => `s1.${kid}.`;

export function rewrapColumn(
  store: RewrapStore,
  sealer: Sealer,
  active: string,
  batch = REWRAP_BATCH,
): Promise<RewrapCounts> {
  return moveColumn(store, (row) => sealer.rewrap(row.value), active, batch);
}

/**
 * Every value of one column, `s1` or JWE, as a JWE under the active key. `stale` and `left` select by `jweUnder`.
 * Each value is opened and sealed again in memory: a JWE's header is its additional data, so its key can't be swapped
 * alone.
 */
export function resealColumn(
  store: RewrapStore,
  sealer: JweSealer,
  contextOf: (rowKey: string) => SealContext,
  active: string,
  batch = REWRAP_BATCH,
): Promise<RewrapCounts> {
  const reseal = (row: SealedRow): Promise<string> => {
    let context: SealContext;
    try {
      context = contextOf(row.key);
    } catch {
      throw new SealError("seal.format");
    }
    return sealer.reseal(row.value, context);
  };
  return moveColumn(store, reseal, active, batch);
}

async function moveColumn(
  store: RewrapStore,
  move: (row: SealedRow) => string | Promise<string>,
  active: string,
  batch: number,
): Promise<RewrapCounts> {
  const rewrapped = new Map<string, number>();
  const failed = new Map<string, number>();
  let raced = 0;
  let after = "";
  for (;;) {
    const rows = await store.stale(active, after, batch);
    for (const row of rows) {
      let next: string;
      try {
        next = await move(row);
      } catch (error) {
        if (!(error instanceof SealError)) throw error;
        add(failed, kidOf(row.value));
        continue;
      }
      if (await store.swap(row, next)) add(rewrapped, kidOf(row.value));
      else raced += 1;
    }
    const last = rows.at(-1);
    if (rows.length < batch || last === undefined) break;
    after = last.key;
  }
  return { rewrapped, failed, raced, left: await store.left(active) };
}
