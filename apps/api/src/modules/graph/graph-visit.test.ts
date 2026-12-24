import { describe, expect, test } from "bun:test";
import { UNREAD } from "./graph.ts";
import type { Did } from "../../shared/identity/index.ts";
import { type GraphVisitPorts, NOTIFIED_SWEEP_MS, UNNOTIFIED_SWEEP_MS, visitMember } from "./graph-visit.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const HOUR = 60 * 60_000;
type Visit = { readonly did: Did };

/** One visit to a member whose row says `held`, and how it ended. */
async function visited(
  held: { tries: number; place?: string } | null,
  extra: Partial<GraphVisitPorts<Visit>>,
  { sweepMs = NOTIFIED_SWEEP_MS, signal = new AbortController().signal } = {},
) {
  const ended: unknown[] = [];
  const reports: unknown[] = [];
  const ports: GraphVisitPorts<Visit> = {
    begin: async (did) => (held === null ? null : { did, place: undefined, ...held }),
    done: async () => void ended.push("done"),
    again: async (_visit, next) => void ended.push(next),
    failed: async (_visit, place) => void ended.push(place === undefined ? "failed" : `failed at ${place}`),
    authorized: async () => true,
    reconcile: async () => ({ ok: true, value: "quiet" }),
    report: (ok, tries) => void reports.push({ ok, tries }),
    ...extra,
  };
  await visitMember(ports, { sweepMs })(DID, signal);
  return { ended, reports };
}

describe("one visit of the graph job", () => {
  test("a member with nothing left to do leaves the queue", async () => {
    expect(await visited({ tries: 1 }, {})).toEqual({ ended: ["done"], reports: [{ ok: true, tries: 1 }] });
  });

  test("nothing is done for a member who is not due, or once the process is stopping", async () => {
    const reconcile = () => Promise.reject(new Error("not asked for"));
    expect(await visited(null, { reconcile })).toEqual({ ended: [], reports: [] });
    let counted = false;
    const begin = async () => ((counted = true), null);
    const late = visited({ tries: 1 }, { begin }, { signal: AbortSignal.abort() });
    expect(
      await late.then(
        () => "ran",
        () => "refused",
      ),
    ).toBe("refused");
    expect(counted).toBe(false);
  });

  test("goes on from the member's place, and leaves the next one its own", async () => {
    let from: string | undefined;
    const { ended } = await visited(
      { tries: 4, place: "a1" },
      { reconcile: async (_did, place) => ((from = place), { ok: true, value: null, place: "a2" }) },
    );
    expect(from).toBe("a1");
    // It did not fail, and the three before it still count, so a failure at its end still backs off.
    expect(ended).toEqual([{ tries: 3, delayMs: 30_000, place: "a2" }]);
  });

  test("a host that answers after failures is told of, and no other", async () => {
    const answeredAfter = async (tries: number, extra: Partial<GraphVisitPorts<Visit>> = {}) => {
      const told: Did[] = [];
      await visited({ tries }, { answered: async (did) => void told.push(did), ...extra });
      return told;
    };
    expect(await answeredAfter(3)).toEqual([DID]);
    expect(await answeredAfter(1)).toEqual([]);
    expect(await answeredAfter(3, { reconcile: async () => ({ ok: false }) })).toEqual([]);
    expect(await answeredAfter(3, { authorized: async () => false })).toEqual([]);
  });

  test("a visit that throws failed, and keeps the place it began at", async () => {
    const reconcile = () => Promise.reject(new Error("private"));
    expect(await visited({ tries: 2, place: "b1" }, { reconcile })).toEqual({
      ended: ["failed at b1"],
      reports: [{ ok: false, tries: 2 }],
    });
  });

  test("told to stop part way it leaves the member due at once, but one that ran out of time failed", async () => {
    const cutBy = (reason: unknown) => {
      const stop = new AbortController();
      const reconcile = async () => {
        stop.abort(reason);
        return { ok: false };
      };
      return visited({ tries: 4, place: "a1" }, { reconcile }, { signal: stop.signal });
    };
    expect(await cutBy(undefined)).toEqual({ ended: [{ tries: 3, delayMs: 0, place: "a1" }], reports: [] });
    expect(await cutBy(new DOMException("late", "TimeoutError"))).toEqual({
      ended: ["failed"],
      reports: [{ ok: false, tries: 4 }],
    });
  });

  test("a failed read of the inbox starts over", async () => {
    const reconcile = async () => ({ ok: false });
    expect((await visited({ tries: 1, place: "b1" }, { reconcile })).ended).toEqual(["failed"]);
  });

  test("a member with an unreadable writer in their inbox comes back within the hour, as no failure", async () => {
    const reconcile = async () => ({ ok: true, value: UNREAD });
    expect((await visited({ tries: 3 }, { reconcile })).ended).toEqual([{ tries: 0, delayMs: HOUR }]);
    const polled = await visited({ tries: 1 }, { reconcile }, { sweepMs: UNNOTIFIED_SWEEP_MS });
    expect(polled.ended).toEqual([{ tries: 0, delayMs: UNNOTIFIED_SWEEP_MS }]);
  });

  test("a member whose list has to be looked at again comes back then, and sooner when something else is left", async () => {
    const found = (value: string | null) => async () => ({ ok: true, value, againMs: 540_000 });
    for (const [value, next] of [
      ["", { tries: 0, delayMs: 540_000 }],
      [UNREAD, { tries: 0, delayMs: 540_000 }],
      [null, { tries: 2, delayMs: 30_000 }],
    ] as const)
      expect((await visited({ tries: 3 }, { reconcile: found(value) })).ended).toEqual([next]);
  });

  test("what a visit leaves for the next goes with it, however it ended", async () => {
    for (const value of ["", UNREAD, null]) {
      const reconcile = async () => ({ ok: true, value, place: "who is away", againMs: 1_000 });
      expect((await visited({ tries: 1 }, { reconcile })).ended).toMatchObject([{ place: "who is away" }]);
    }
    const reconcile = async () => ({ ok: false, place: "who is away" });
    expect((await visited({ tries: 1 }, { reconcile })).ended).toEqual(["failed at who is away"]);
  });

  test("a member whose grant is gone is left alone, and one it cannot be asked about is not", async () => {
    const reconcile = () => Promise.reject(new Error("not asked for"));
    expect((await visited({ tries: 1 }, { reconcile, authorized: async () => false })).ended).toEqual(["done"]);
    const unknown = await visited({ tries: 1 }, { authorized: () => Promise.reject(new Error("db")) });
    expect(unknown.ended).toEqual(["failed"]);
  });

  test("an end Postgres does not take is no failure of the job", async () => {
    const done = () => Promise.reject(new Error("db"));
    expect((await visited({ tries: 1 }, { done })).reports).toEqual([{ ok: true, tries: 1 }]);
  });
});
