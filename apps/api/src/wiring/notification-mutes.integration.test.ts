// Saves of one member's notification settings that cross each other, in every order their steps can take, over the real
// row as `backend`: a sender is hidden from the moment a save asks for it until a save that came later shows it again,
// or the one that hid it is refused (docs/protocol/notification-settings.md).
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { createNotificationChoices } from "../libs/postgres/notification-choices.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Change, ChoicesStore, Member } from "../modules/preferences/notification-settings/contracts.ts";
import { applied, createNotificationSettings } from "../modules/preferences/notification-settings/settings.ts";
import type { Did } from "../shared/identity/index.ts";

const ME = `did:plc:${"a".repeat(24)}` as Did;

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let me: Member;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => {
  await postgres.empty(database);
  const [userId = ""] = await signUp((text) => postgres.sql(database, text), ME);
  me = { did: ME, userId };
});

/** What a save does, and how the member's server answers it. */
const SAVES = {
  "hide, saved": { change: { source: "people", show: false }, fails: null },
  "hide, server away": { change: { source: "people", show: false }, fails: "pds_unreachable" },
  "hide, refused": { change: { source: "people", show: false }, fails: "scope_missing" },
  "show, saved": { change: { source: "people", show: true }, fails: null },
  "badge, saved": { change: { source: "people", badge: false }, fails: null },
} as const satisfies Record<string, { change: Change; fails: "pds_unreachable" | "scope_missing" | null }>;
type Save = keyof typeof SAVES;

type Actor = {
  readonly save: Save;
  /** `turn` is held until no other save has its turn. */
  state: "running" | "held" | "turn" | "done";
  go: () => void;
  /** When its steps were done, by the count of steps so far. */
  arrived?: number;
  asked?: number;
  began?: number;
  saved?: number;
  refused?: number;
};

/** The saves, each held before every step that others can see. */
function crossing(saves: readonly Save[]) {
  const real = createNotificationChoices(pool);
  const acting = new AsyncLocalStorage<Actor>();
  const actors: Actor[] = saves.map((save) => ({ save, state: "running", go: () => {} }));
  let changed = Promise.withResolvers<void>();
  let clock = 0;
  const become = (actor: Actor, state: Actor["state"]) => {
    actor.state = state;
    changed.resolve();
    changed = Promise.withResolvers<void>();
  };
  const hold = (actor: Actor, state: "held" | "turn") =>
    new Promise<void>((resolve) => {
      actor.go = resolve;
      become(actor, state);
    });
  const step = async <T>(
    done: "arrived" | "asked" | "saved" | "refused" | null,
    work: () => Promise<T>,
  ): Promise<T> => {
    const actor = acting.getStore();
    if (actor === undefined) return await work();
    await hold(actor, "held");
    const result = await work();
    clock += 1;
    if (done !== null) actor[done] ??= clock;
    return result;
  };
  const choices: ChoicesStore = {
    ...real,
    mute: (...args) => step("asked", () => real.mute(...args)),
    unmute: (...args) =>
      step(acting.getStore()?.save === "hide, refused" ? "refused" : null, () => real.unmute(...args)),
    wait: (...args) => step(null, () => real.wait(...args)),
    saved: (...args) => step("saved", () => real.saved(...args)),
    of: async (userId) => {
      const actor = acting.getStore();
      if (actor?.save === "show, saved" && actor.arrived === undefined && turn !== actor)
        return await step("arrived", () => real.of(userId));
      const held = await real.of(userId);
      // The first look of a save that has its turn; the others are for its answer.
      if (actor !== undefined && turn === actor) actor.began ??= clock += 1;
      return held;
    },
  };
  let record: unknown = null;
  let cid = 0;
  let turn: Actor | null = null;
  const settings = createNotificationSettings({
    choices,
    store: {
      async load() {
        const actor = acting.getStore();
        const fails = actor === undefined ? null : SAVES[actor.save].fails;
        return fails === null ? { ok: true, value: record, cid: String(cid) } : { ok: false, failure: fails };
      },
      async saveOver(_did, next) {
        record = next;
        cid += 1;
        return { ok: true };
      },
    },
    // One at a time, as the advisory lock has it, in any order.
    async serialize(_did, work) {
      const actor = acting.getStore();
      if (actor === undefined) return await work();
      await hold(actor, "turn");
      turn = actor;
      try {
        return await work();
      } finally {
        turn = null;
      }
    },
    watch: async () => {},
    now: () => "2026-12-23T00:00:00.000Z",
  });
  const settled = async () => {
    while (actors.some(({ state }) => state === "running")) await changed.promise;
  };
  const failures: unknown[] = [];
  return {
    actors,
    settled,
    failures,
    start: () => {
      for (const actor of actors)
        void acting
          .run(actor, () => settings.edit(me, [SAVES[actor.save].change]))
          .catch((error: unknown) => failures.push(error))
          .finally(() => {
            // Refused is refused from its answer on, whether or not it took anything back.
            if (actor.save === "hide, refused") actor.refused ??= clock += 1;
            become(actor, "done");
          });
    },
    advance: async (actor: Actor) => {
      actor.state = "running";
      actor.go();
      await settled();
    },
    /** The saves whose next step can be taken now. */
    open: () => actors.flatMap(({ state }, n) => (state === "held" || (state === "turn" && turn === null) ? [n] : [])),
    isHidden: async () => {
      const held = await real.of(me.userId);
      return applied(held.settings, held.muted).get("people")?.show === false;
    },
    /** The next read, once the member's server is there: what waits is saved. */
    readAgain: () => settings.get(me),
  };
}

/**
 * Whether the sender is to be hidden after the steps done so far: someone hid it, and nobody who came later showed it.
 * Whose turn came first decides nothing.
 */
function shouldHide(actors: readonly Actor[]): boolean {
  const isShown = (since: number) =>
    actors.some(({ save, arrived = 0, saved }) => save === "show, saved" && saved !== undefined && arrived > since);
  return actors.some((actor) => {
    const { asked, refused } = actor;
    if (asked === undefined || isShown(asked)) return false;
    // Refused, but another save found it hidden meanwhile and saved it with its own.
    return (
      refused === undefined ||
      actors.some(({ began = 0, saved }) => saved !== undefined && began > asked && began < refused)
    );
  });
}

/** A save that shows the sender is turned down only for one that hid it since. */
const isTurnedDownWell = (actors: readonly Actor[]) =>
  actors.every(
    ({ save, saved, arrived = 0, began = 0 }) =>
      save !== "show, saved" || saved !== undefined || actors.some(({ asked = 0 }) => asked > arrived && asked < began),
  );

/** Runs `saves` in every order their steps can take; answers each step after which the sender is hidden wrongly or not. */
async function everyOrder(saves: readonly Save[]) {
  const wrong: string[] = [];
  let orders = 0;
  // Each order is run from its start; one that leaves a choice adds the others for later.
  const left: number[][] = [[]];
  for (let order = left.pop(); order !== undefined; order = left.pop()) {
    await postgres.sql(database, "DELETE FROM app.notification_choices");
    const run = crossing(saves);
    run.start();
    await run.settled();
    const taken: number[] = [];
    const check = async (at: string) => {
      const hidden = await run.isHidden();
      if (hidden !== shouldHide(run.actors))
        wrong.push(`${saves.join(" + ")}: ${taken.join("")} ${at} hidden=${hidden}`);
    };
    for (;;) {
      const open = run.open();
      if (open.length === 0) break;
      const next = order[taken.length] ?? open[0];
      const actor = next === undefined ? undefined : run.actors[next];
      if (next === undefined || actor === undefined) throw new Error("no step");
      if (taken.length >= order.length) for (const n of open.slice(1)) left.push([...taken, n]);
      taken.push(next);
      await run.advance(actor);
      await check("step");
    }
    expect(run.actors.map(({ state }) => state)).toEqual(saves.map(() => "done"));
    expect(run.failures).toEqual([]);
    if (!isTurnedDownWell(run.actors)) wrong.push(`${saves.join(" + ")}: ${taken.join("")} turned down`);
    await run.readAgain();
    await check("read again");
    orders += 1;
  }
  return { wrong, orders };
}

const all = Object.keys(SAVES) as Save[];
test.each(all.flatMap((one, n) => all.slice(n).map((two) => [one, two] as const)))(
  "%s and %s, in every order",
  async (one, two) => {
    const { wrong, orders } = await everyOrder([one, two]);
    expect(wrong).toEqual([]);
    expect(orders).toBeGreaterThan(1);
  },
  30_000,
);

test.each(["hide, server away", "hide, refused"] as const)(
  "%s, with one that waits and one that shows, in every order",
  async (third) => {
    const { wrong, orders } = await everyOrder(["hide, server away", "show, saved", third]);
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(orders).toBeGreaterThan(200);
  },
  120_000,
);
