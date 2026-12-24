// The clock of a choice of who sees the page (level-turns.ts): no write is begun after its time, and the answer comes in
// time whatever does not answer. What the choices do to each other is in app-tests/unfinished-narrowing.integration.test.ts.
import { expect, test } from "bun:test";
import type { Ask, Narrowing } from "../../shared/documents/narrowing.ts";
import type { Did } from "../../shared/identity/index.ts";
import { createLevelTurns, type LevelTurnDeps } from "./level-turns.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const never = (): Promise<never> => new Promise<never>(() => undefined);
const leave = () => Promise.resolve();

/** One page's change on record, in memory, and a lease that is always free; `more` replaces what a test is about. */
function world(more: Partial<LevelTurnDeps> = {}) {
  let row: Narrowing | undefined;
  let mayGo = () => Promise.resolve(true);
  const slow = { ofMs: 0, writeMs: 0 };
  const begin = async (_did: Did, ask: Ask): Promise<Narrowing> =>
    (row = { ...ask, version: crypto.randomUUID(), state: "moving", rev: null } as Narrowing);
  const turns = createLevelTurns({
    lease: {
      run: (_name, work, goesOn = () => Promise.resolve(true)) => {
        mayGo = goesOn;
        return work();
      },
    },
    narrowings: {
      of: async () => {
        await Bun.sleep(slow.ofMs);
        return row === undefined ? [] : [row];
      },
      sentOn: () => Promise.resolve(undefined),
      known: () => Promise.resolve({ newest: null, level: null, indexed: new Map() }),
    },
    write: async (change) => {
      await Bun.sleep(slow.writeMs);
      return change({
        begin,
        update: async (_did, held, to) => (row = { ...held, ...to } as Narrowing),
        clear: async () => ((row = undefined), null),
        sending: () => Promise.resolve(),
        behind: () => Promise.resolve(),
      });
    },
    record: (did, level, _over, inTime) =>
      inTime()
        ? begin(did, { card: "", level, ownLevel: null, withPage: false, sourceCid: null })
        : Promise.resolve(null),
    taken: async () => false,
    shownLevel: async () => "only-me",
    times: { turnMs: 150, waitMs: 250, answerMs: 1_000 },
    ...more,
  });
  return { turns, slow, row: () => row, mayGo: () => mayGo() };
}
/** What `work` answers, and whether that was well within `ms` of the answer's time. */
const timed = async <T>(work: Promise<T>) => {
  const began = performance.now();
  const value = await work;
  return { value, ms: performance.now() - began };
};

test("a write is refused when its time went while the change on record was read", async () => {
  const w = world();
  let asked: boolean | undefined;
  await w.turns.choose(
    DID,
    "public",
    async () => {
      w.slow.ofMs = 200;
      asked = await w.mayGo();
      w.slow.ofMs = 0;
    },
    leave,
  );
  expect(asked).toBe(false);
});

test("an opening whose time is over does not lift what holds others, and is not called open", async () => {
  const w = world();
  const chosen = await w.turns.choose(
    DID,
    "public",
    async () => {
      const held = await w.turns.narrowings.begin(DID, {
        card: "",
        level: "only-me",
        ownLevel: null,
        withPage: false,
        sourceCid: null,
      });
      await Bun.sleep(170);
      await w.turns.narrowings.clear(DID, held);
    },
    leave,
  );
  expect(chosen).toEqual({ kind: "stopped" });
  expect(w.row()?.level).toBe("only-me");
});

test.each(["clear", "update"] as const)(
  "a %s that waited past its time for its transaction changes nothing",
  async (step) => {
    const w = world();
    const chosen = await w.turns.choose(
      DID,
      "public",
      async () => {
        const ask = { card: "", level: "only-me", ownLevel: null, withPage: false, sourceCid: null } as const;
        const held = await w.turns.narrowings.begin(DID, ask);
        w.slow.writeMs = 170;
        if (step === "clear") await w.turns.narrowings.clear(DID, held);
        else await w.turns.narrowings.update(DID, held, { level: "public" });
      },
      leave,
    );
    expect(chosen).toEqual({ kind: "stopped" });
    expect(w.row()?.level).toBe("only-me");
  },
);

test.each<[string, Partial<LevelTurnDeps>]>([
  ["the first look at what is on record", { shownLevel: never }],
  ["whether somebody has the turn", { taken: never, shownLevel: async () => undefined }],
  ["recording the choice", { record: never, shownLevel: async () => "public" as const }],
])("the answer comes in time when %s has none", async (_what, more) => {
  const { value, ms } = await timed(world(more).turns.choose(DID, "friends", async () => "made", leave));
  expect(value).toEqual({ kind: "unknown" });
  expect(ms).toBeLessThan(5_000);
});

test("the answer comes in time when putting an opening right, or leaving it to the job, has none", async () => {
  const opening = (w: ReturnType<typeof world>, left: () => Promise<void>) =>
    w.turns.choose(
      DID,
      "public",
      async () => {
        await w.turns.narrowings.begin(DID, {
          card: "",
          level: "only-me",
          ownLevel: null,
          withPage: false,
          sourceCid: null,
        });
        return never();
      },
      left,
    );
  expect(await opening(world({ record: never }), leave)).toEqual({ kind: "unknown" });
  expect(await opening(world(), never)).toEqual({ kind: "unknown" });
  expect(await opening(world(), leave)).toEqual({ kind: "stopped" });
});
