// Choosing who sees the page, when changes to it overlap. A change to fewer people is recorded before it waits for the
// page's turn, so it holds everyone else to it at once, however long the change under way takes. That change asks before
// each write whether a newer choice was recorded, and stops when there is one: two choices never undo each other, and
// where their order cannot be told the one for fewer people stays. The member is answered before web gives the request
// up, all of it by one clock that is looked at right before each write, and what is left goes on in the page job.
import { AsyncLocalStorage } from "node:async_hooks";
import { neverBegan } from "../../shared/busy.ts";
import {
  heldFor,
  holds,
  type Narrowing,
  type Narrowings,
  type ShownLevel,
  pictureFile,
  stricter,
  WHOLE_PAGE,
} from "../../shared/documents/narrowing.ts";
import type { createPageLease } from "../../shared/documents/page-lease.ts";
import { narrows, type Visibility } from "../../shared/documents/visibility.ts";
import type { Did } from "../../shared/identity/index.ts";

type RowWrites = Omit<Narrowings, "of" | "sentOn" | "known">;

export type LevelTurnDeps = {
  readonly lease: Pick<ReturnType<typeof createPageLease>, "run">;
  /** The changes on record. */
  readonly narrowings: Pick<Narrowings, "of" | "sentOn" | "known">;
  /** One write to them within a turn, in one transaction with the look at its lease. */
  readonly write: <T>(change: (own: RowWrites) => Promise<T>) => Promise<T>;
  /** Records a choice outside any turn, over version `over` only; null when another took its place, or not `inTime`. */
  readonly record: (
    did: Did,
    level: Visibility,
    over: string | null,
    inTime: () => boolean,
  ) => Promise<Narrowing | null>;
  /** Whether somebody has the page's turn now. */
  readonly taken: (did: Did) => Promise<boolean>;
  readonly shownLevel?: ShownLevel | undefined;
  readonly times?: LevelTimes | undefined;
};

/**
 * Each from when the member chose. `turnMs`: after it the change begins no new write. `waitMs`: it is no longer waited
 * for, and what it left is put right. `answerMs`: the member is answered, whatever Postgres or their server does.
 */
export type LevelTimes = { readonly turnMs: number; readonly waitMs: number; readonly answerMs: number };
/** Web gives a request up after 30 seconds (REQUEST_DEADLINE_MS), and asks who is signed in before this. */
const TIMES: LevelTimes = { turnMs: 15_000, waitMs: 18_000, answerMs: 22_000 };

/**
 * What came of a choice. `done`: the change ran to its end. `held`: others are held to it, and the page job writes it.
 * `replaced`: a later choice is what holds. `stopped`: time was over, and the page is as it was. `opened`: it is open,
 * and the page job goes on with the rest; `waiting` cards have a change of their own, which can need the member's choice.
 * `unknown`: what holds could not be told in time.
 */
export type Chosen<T> =
  | { readonly kind: "done"; readonly value: T }
  | { readonly kind: "opened"; readonly waiting: number }
  | { readonly kind: "held" | "replaced" | "stopped" | "unknown" };
type Stands = "held" | "replaced" | "stopped" | "opened" | "unknown";

type Turn = {
  /** The version of the page's row this turn knows; undefined until it has looked. */
  known: string | null | undefined;
  ended: boolean;
  /** Whether it may still begin a write. */
  readonly inTime: () => boolean;
  /** It wrote the page open, and nothing holds others any more. */
  opened: boolean;
};

/** Asked right before each write to the page's row. */
const mayWrite = (turn: Turn): void => {
  if (turn.ended || !turn.inTime()) throw new Error("page turn over");
};
/** A row read in this turn can be a later choice's already, which is not this turn's to change. */
const owns = (turn: Turn, held: Narrowing): boolean => !turn.ended && held.version === turn.known;

const TRIES = 5;
const wholeOf = async (narrowings: Pick<Narrowings, "of">, did: Did) =>
  (await narrowings.of(did)).find((each) => each.card === WHOLE_PAGE);

export function createLevelTurns(deps: LevelTurnDeps) {
  const { lease, record, taken, shownLevel, times = TIMES } = deps;
  const turns = new AsyncLocalStorage<Turn>();
  const versionNow = async (did: Did) => (await wholeOf(deps.narrowings, did))?.version ?? null;
  const newest = (did: Did, turn: Turn) => async () =>
    !turn.ended &&
    // Without an answer the turn may not go on, and whoever asked hears that it stopped.
    // ast-grep-ignore: no-silent-catch
    (turn.known === undefined || (await versionNow(did).catch(() => undefined)) === turn.known);

  /**
   * Within such a turn a write to the page's row is over the version it knows, and only while it may go on. That is
   * looked at in the write's own transaction, as the wait for a connection and for the lease can take seconds.
   */
  const inTurn = <T>(turn: Turn | undefined, change: (own: RowWrites) => Promise<T>): Promise<T> =>
    deps.write((own) => {
      if (turn !== undefined) mayWrite(turn);
      return change(own);
    });
  const turnFor = (card: string) => (card === WHOLE_PAGE ? turns.getStore() : undefined);
  const narrowings: Narrowings = {
    of: deps.narrowings.of,
    begin: async (did, ask, over) => {
      const turn = turnFor(ask.card);
      const row = await inTurn(turn, (own) => own.begin(did, ask, turn === undefined ? over : turn.known));
      if (turn !== undefined) turn.known = row.version;
      return row;
    },
    update: async (did, held, to) => {
      const turn = turnFor(held.card);
      if (turn !== undefined && !owns(turn, held)) return null;
      const row = await inTurn(turn, (own) => own.update(did, held, to));
      if (turn !== undefined && row !== null) turn.known = row.version;
      return row;
    },
    clear: async (did, held, end) => {
      const turn = turnFor(held.card);
      if (turn !== undefined && !owns(turn, held)) return null;
      const known = await inTurn(turn, (own) => own.clear(did, held, end));
      if (turn !== undefined) Object.assign(turn, { known, opened: true });
      return known;
    },
    sending: (did, head) => inTurn(undefined, (own) => own.sending(did, head)),
    sentOn: deps.narrowings.sentOn,
    known: deps.narrowings.known,
    behind: (did, rev) => inTurn(undefined, (own) => own.behind(did, rev)),
  };

  /** Runs `work` in the page's turn. It stops at its next write once the member chooses again who sees the page. */
  const run = <T>(did: Did, work: () => Promise<T>, goesOn = () => Promise.resolve(true)): Promise<T> => {
    const turn: Turn = { known: undefined, ended: false, opened: false, inTime: () => true };
    const newer = newest(did, turn);
    return lease.run(
      did,
      async () => {
        turn.known = await versionNow(did);
        return turns.run(turn, work);
      },
      async () => (await goesOn()) && (await newer()),
    );
  };

  /**
   * Holds everyone to `level`, or to what they are held to when that is fewer people. Unless `always`, only when it is
   * certain to be fewer people than are shown the page now, or a change under way may be opening it. Null, with nothing
   * recorded, once it is not `inTime`.
   */
  async function hold(
    did: Did,
    level: Visibility,
    inTime: () => boolean,
    always = false,
  ): Promise<{ version: string | null; row?: Narrowing } | null> {
    for (let left = TRIES; ; left -= 1) {
      const row = await wholeOf(deps.narrowings, did);
      const version = row?.version ?? null;
      if (level === "public") return { version };
      const shown = await shownLevel?.(did, WHOLE_PAGE);
      if (!always && !(shown !== undefined && narrows(shown, level)) && !(await taken(did))) return { version };
      const most = shown === undefined ? level : stricter(shown, level);
      const held = await record(
        did,
        row !== undefined && holds(row) ? stricter(row.level, most) : most,
        version,
        inTime,
      );
      if (held !== null) return { version: held.version, row: held };
      if (!inTime()) return null;
      if (left <= 1) throw new Error("page narrowing replaced");
    }
  }

  /**
   * Makes `change`, the member's choice of `level` for the page, in the page's turn, and calls `leave` when something of
   * it is left to the page job. Answers within `answerMs`. Throws when the turn did not come in time and nothing holds
   * others to the choice.
   */
  async function choose<T>(
    did: Did,
    level: Visibility,
    change: () => Promise<T>,
    leave: () => Promise<void>,
  ): Promise<Chosen<T>> {
    const began = performance.now();
    const before = (end: keyof LevelTimes) => () => performance.now() - began < times[end];
    const unknown = Promise.withResolvers<Chosen<T>>();
    const timer = setTimeout(() => unknown.resolve({ kind: "unknown" }), times.answerMs);
    const answer = async (): Promise<Chosen<T>> => {
      const chosen = await attempt(did, level, change, began, before("turnMs"), before("answerMs"));
      if (chosen.kind === "done") return chosen;
      // Also when the member was answered without it: the job looks at what this left.
      await leave();
      if (chosen.kind !== "opened") return { kind: chosen.kind };
      const waiting = (await deps.narrowings.of(did)).filter(
        (row) => holds(row) && row.card !== WHOLE_PAGE && pictureFile(row) === undefined && row.deletes !== true,
      );
      return { kind: "opened", waiting: waiting.length };
    };
    try {
      return await Promise.race([answer(), unknown.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function attempt<T>(
    did: Did,
    level: Visibility,
    change: () => Promise<T>,
    began: number,
    inTime: () => boolean,
    answerable: () => boolean,
  ): Promise<{ readonly kind: "done"; readonly value: T } | { readonly kind: Stands }> {
    const before = await hold(did, level, inTime);
    if (before === null) return { kind: "stopped" };
    const turn: Turn = { known: before.version, ended: false, opened: false, inTime };
    const newer = newest(did, turn);
    // The clock last: the question before it can take seconds.
    const work = lease.run(
      did,
      () => turns.run(turn, change),
      async () => (await newer()) && inTime(),
    );
    const late = Promise.withResolvers<"late">();
    const timer = setTimeout(() => late.resolve("late"), Math.max(0, times.waitMs - (performance.now() - began)));
    let ran: { readonly value: T } | "late" | "busy" | { readonly error: unknown };
    try {
      ran = await Promise.race([work.then((value) => ({ value })), late.promise]);
    } catch (error) {
      if (neverBegan(error)) {
        // Whoever has the turn may be opening the page.
        const held = before.row ?? (await hold(did, level, inTime, true))?.row;
        if (held === undefined || held.level !== level) throw error;
        ran = "busy";
      } else ran = { error };
    } finally {
      clearTimeout(timer);
    }
    if (ran === "late") {
      // What it still waits for may land, so nothing else of it may count from here on.
      turn.ended = true;
      // The member is answered without it, and the page job looks at what it left.
      // ast-grep-ignore: no-silent-catch
      void work.catch(() => undefined);
    }
    const now = await wholeOf(deps.narrowings, did);
    const last = (now?.version ?? null) === turn.known;
    if (typeof ran === "object" && "value" in ran && last) return { kind: "done", value: ran.value };
    const stands = await standing(did, level, ran === "late" ? turn : undefined, now, answerable);
    if (typeof ran === "object" && "error" in ran && last && stands.kind !== "held") {
      // The page is open, whatever stopped the steps after that; the job goes on with them.
      if (turn.opened) return { kind: "opened" };
      // Else it is as it was. Unless it was only time that stopped this, the failure is the member's to hear.
      if (!inTime()) return { kind: "stopped" };
      throw ran.error;
    }
    return stands;
  }

  /** What holds for the page after a choice of `level` that did not run to its end, or was followed by another. */
  async function standing(
    did: Did,
    level: Visibility,
    late: Turn | undefined,
    now: Narrowing | undefined,
    answerable: () => boolean,
  ): Promise<{ readonly kind: Stands }> {
    const held = heldFor(now === undefined ? [] : [now], WHOLE_PAGE);
    if (held !== undefined && held.level === level) return { kind: "held" };
    if (late === undefined) return { kind: "replaced" };
    const over = late.opened ? "opened" : "stopped";
    if (now === undefined) return { kind: over };
    if (now.version !== late.known) return { kind: "replaced" };
    if (held === undefined) return { kind: over };
    // An opening that ran out of time: the page keeps the level from before, also when its last write still lands.
    if ((await record(did, held.level, held.version, answerable)) !== null) return { kind: "stopped" };
    if (!answerable()) return { kind: "unknown" };
    const last = await wholeOf(deps.narrowings, did);
    return { kind: last === undefined || !holds(last) ? "opened" : "replaced" };
  }

  return { narrowings, run, choose };
}
