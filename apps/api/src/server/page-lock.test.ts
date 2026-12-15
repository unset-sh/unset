import { describe, expect, test } from "bun:test";
import type { Did } from "../domains/identity/index.ts";
import type { CardRepo } from "../domains/profile/card-repo.ts";
import { createLogger } from "../shared/log/index.ts";
import { createPageLock } from "./page-lock.ts";
import type { Pool } from "../adapters/postgres/pool.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

/** A lock pool whose transaction's commit fails, as when its connection drops while the work runs. */
const droppingPool = (drop: Promise<void>) =>
  ({
    begin: async (run: (tx: unknown) => Promise<unknown>) => {
      void run(async () => [{ value: "0" }]);
      await drop;
      throw new Error("connection lost");
    },
  }) as unknown as Pool;

describe("the page lock", () => {
  test("a store refuses writes once the lock is lost, and held says so", async () => {
    let dropNow = () => {};
    const drop = new Promise<void>((resolve) => (dropNow = resolve));
    const lock = createPageLock({
      pool: droppingPool(drop),
      log: createLogger({ service: "api", commit: "a".repeat(40), env: "test", write: () => {} }),
    });
    const writes: string[] = [];
    const repo = lock.guard({
      applyWrites: async () => (writes.push("written"), { ok: true, records: [] }),
      uploadPicture: async () => ({ ok: false, failure: "failed" }),
    } as unknown as CardRepo);
    const seen = await lock.run(A, async () => {
      const before = [lock.held(), (await repo.applyWrites(A, [], "head")).ok] as const;
      dropNow();
      await Bun.sleep(0);
      await Bun.sleep(0);
      const after = [lock.held(), await repo.applyWrites(A, [], "head")] as const;
      return { before, after };
    });
    expect(seen.before).toEqual([true, true]);
    expect(seen.after).toEqual([false, { ok: false, failure: "pds_unreachable" }]);
    expect(writes).toEqual(["written"]);
  });
});
