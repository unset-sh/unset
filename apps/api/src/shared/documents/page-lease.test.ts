import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { createPageLease, type HoldLock } from "./page-lease.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

function lockThatDrops() {
  let drop = () => {};
  let answer = true;
  const names: string[] = [];
  const hold: HoldLock = (name, work, onLost) => {
    names.push(name);
    drop = onLost;
    return work(async () => answer);
  };
  return {
    hold,
    names,
    /** The lock goes, and the holder is told. */
    drop: () => drop(),
    /** The lock goes, and only asking tells. */
    dropSilently: () => {
      answer = false;
    },
  };
}

function recordingRepo(writes: string[]) {
  return {
    applyWrites: async () => (writes.push("written"), { ok: true, records: [] }),
    uploadPicture: async () => (writes.push("uploaded"), { ok: true, blob: {} }),
  } as unknown as CardRepo;
}

describe("the page lease", () => {
  test("runs the change under the lock named by the member", async () => {
    const lock = lockThatDrops();
    const lease = createPageLease(lock.hold);
    expect(await lease.run(A, async () => "done")).toBe("done");
    expect(lock.names).toEqual([A]);
  });

  test("a guarded store refuses writes once the lock is lost, and held says so", async () => {
    const lock = lockThatDrops();
    const lease = createPageLease(lock.hold);
    const writes: string[] = [];
    const repo = lease.guard(recordingRepo(writes));
    const seen = await lease.run(A, async () => {
      const before = [lease.held(), (await repo.applyWrites(A, [], "head")).ok] as const;
      lock.drop();
      const after = [lease.held(), await repo.applyWrites(A, [], "head")] as const;
      return { before, after };
    });
    expect(seen.before).toEqual([true, true]);
    expect(seen.after).toEqual([false, { ok: false, failure: "pds_unreachable" }]);
    expect(writes).toEqual(["written"]);
  });

  test("a lock that went without a word stops a store's writes and any other guarded one", async () => {
    const lock = lockThatDrops();
    const lease = createPageLease(lock.hold);
    const writes: string[] = [];
    const repo = lease.guard(recordingRepo(writes));
    const record = lease.only(async (what: string) => writes.push(what));
    await lease.run(A, async () => {
      await record("recorded");
      lock.dropSilently();
      expect(await repo.applyWrites(A, [], "head")).toEqual({ ok: false, failure: "pds_unreachable" });
      expect(await repo.uploadPicture(A, new Uint8Array())).toEqual({ ok: false, failure: "pds_unreachable" });
      await expect(record("recorded late")).rejects.toThrow("page lease lost");
    });
    expect(writes).toEqual(["recorded"]);
  });

  test("a lost lock stops picture uploads too", async () => {
    const lock = lockThatDrops();
    const lease = createPageLease(lock.hold);
    const writes: string[] = [];
    const repo = lease.guard(recordingRepo(writes));
    const result = await lease.run(A, async () => {
      lock.drop();
      return repo.uploadPicture(A, new Uint8Array());
    });
    expect(result).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(writes).toEqual([]);
  });

  test("a lost lock stops any other guarded write, which says so", async () => {
    const lock = lockThatDrops();
    const lease = createPageLease(lock.hold);
    const writes: string[] = [];
    const record = lease.only(async (what: string) => writes.push(what));
    await lease.run(A, async () => {
      await record("recorded");
      lock.drop();
      await expect(record("recorded late")).rejects.toThrow("page lease lost");
    });
    expect(writes).toEqual(["recorded"]);
  });

  test("outside a lease nothing is written, also after one that another call lost", async () => {
    const lock = lockThatDrops();
    const lease = createPageLease(lock.hold);
    const writes: string[] = [];
    const repo = lease.guard(recordingRepo(writes));
    const record = lease.only(async (what: string) => writes.push(what));
    const refused = { ok: false, failure: "pds_unreachable" } as const;
    expect([lease.held(), await lease.stillHeld()]).toEqual([false, false]);
    expect(await repo.applyWrites(A, [], "head")).toEqual(refused);
    expect(await repo.uploadPicture(A, new Uint8Array())).toEqual(refused);
    await expect(record("recorded")).rejects.toThrow("page lease lost");
    await lease.run(A, async () => lock.drop());
    expect(await repo.applyWrites(A, [], "head")).toEqual(refused);
    await lease.run(A, async () => repo.applyWrites(A, [], "head"));
    expect(writes).toEqual(["written"]);
  });

  test("what a turn found of the member's spaces goes with it", async () => {
    const lease = createPageLease(lockThatDrops().hold);
    expect(lease.spaces()).toBeUndefined();
    await lease.run(A, async () => {
      lease.spaces()?.set("private", "at:space/a");
      expect([...(lease.spaces() ?? [])]).toEqual([["private", "at:space/a"]]);
    });
    await lease.run(A, async () => expect(lease.spaces()?.size).toBe(0));
  });

  test("a change within a lease uses it, lost or not, and takes one only outside", async () => {
    const lock = lockThatDrops();
    const lease = createPageLease(lock.hold);
    expect(await lease.within(A, async () => lease.held())).toBe(true);
    await lease.run(A, async () => {
      expect(await lease.within(A, async () => lease.held())).toBe(true);
      lock.drop();
      expect(await lease.within(A, async () => lease.held())).toBe(false);
    });
    expect(lock.names).toEqual([A, A]);
  });
});
