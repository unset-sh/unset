// Two processes take turns on one member's page over a real PDS, and the first sleeps between asking for its lease and
// sending its batch. A lease cannot stop that batch (docs/decisions/0026): the PDS must, by the batch's own guard. Each
// place a page is written to is tried with its guard, and once without as the control, where the late batch does harm.
//   SPACES_PDS=http://127.0.0.1:2583 SPACES_HANDLE_DOMAIN=.test SPACES_OPEN_SIGN_UP=true \
//     bun run check:fence
// ROUNDS repeats each case. It fails, not skips, without the PDS and the Postgres that PGHOST names.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { newAccount, PDS } from "../libs/atproto/accounts.check.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { callsTo, type PdsMember } from "../libs/atproto/test-pds.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { AUDIENCE_SPACES } from "../shared/records/audience.ts";
import { silent } from "./test-member-grants.ts";
import { until } from "./test-process.ts";
import type { Place, Turn, TurnOptions } from "./test-turn-app.ts";

const ROUNDS = Number(process.env.ROUNDS ?? 3);
const KEY = "3jzfcijpj2z2a";

let postgres: TestPostgres;
let database: string;
let connection: TurnOptions["postgres"];
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());

const started: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const child of started.splice(0)) {
    child.kill("SIGKILL");
    await child.exited;
  }
});

/** A member whose card is in `place`, with the words found there later. */
async function member(place: Place) {
  const { did, bearer } = await newAccount();
  const made: PdsMember = { did, bearer };
  const call = callsTo(PDS, [made], silent);
  const repo =
    place === "public"
      ? createCardRepo(call)
      : createSpaceCardRepo(call, ...(place === "friends" ? [AUDIENCE_SPACES.friends] : []));
  const record = { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: "first" } };
  const head = await repo.latestCommit(did);
  if (!head.ok) throw new Error(head.failure);
  const saved = await repo.applyWrites(
    did,
    [{ op: "create", collection: CARD_COLLECTION, rkey: KEY, record }],
    head.cid,
  );
  if (!saved.ok) throw new Error(saved.failure);
  return {
    made,
    words: async () => {
      const found = await repo.loadCard(did, KEY);
      if (!found.ok) throw new Error(found.failure);
      return (found.value as typeof record).content.text;
    },
  };
}

function turn(options: Omit<TurnOptions, "postgres" | "pds" | "rkey">) {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/test-turn-app.ts`], {
    env: { PATH: process.env.PATH ?? "" },
    stdin: new Blob([JSON.stringify({ postgres: connection, pds: PDS, rkey: KEY, ...options } satisfies TurnOptions)]),
    stdout: "pipe",
    stderr: "inherit",
  });
  started.push(child);
  return {
    /** Whether the whole process is stopped, as `ps` tells. */
    asleep: async () => (await Bun.$`ps -o stat= -p ${child.pid}`.nothrow().text()).startsWith("T"),
    wake: () => child.kill("SIGCONT"),
    ended: async () => JSON.parse(await new Response(child.stdout).text()) as Turn,
    running: () => child.exitCode === null,
  };
}

/** The first process sleeps before its batch leaves, another has its whole turn, and the first wakes. */
async function overtaken(place: Place, guarded: boolean) {
  const { made, words } = await member(place);
  const slow = turn({ member: made, place, text: "late", guarded, sleeps: true });
  await until(() => slow.asleep());
  const quick = await turn({ member: made, place, text: "newer", guarded: true, sleeps: false }).ended();
  expect(quick).toMatchObject({ statuses: [200], saved: { ok: true } });
  expect(await words()).toBe("newer");
  slow.wake();
  const late = await slow.ended();
  // The turns overlapped: the lease alone kept nobody out.
  expect(late.began).toBeLessThan(quick.began);
  expect(late.ended).toBeGreaterThan(quick.ended);
  const at = (ms: number) => `${Math.round(ms - late.began)} ms`;
  process.stdout.write(
    `${place}, ${guarded ? "guarded" : "no guard"}: slow turn 0 ms to ${at(late.ended)}, ` +
      `quick turn ${at(quick.began)} to ${at(quick.ended)}, late batch answered ${late.statuses.join()}\n`,
  );
  return { late, words: await words() };
}

describe.each<Place>(["public", "private", "friends"])("a batch to the %s page that outlived its lease", (place) => {
  test(
    "is refused by the PDS, and the newer words stay",
    async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const { late, words } = await overtaken(place, true);
        expect(late).toMatchObject({ statuses: [400], saved: { ok: false, failure: "conflict" } });
        expect(words).toBe("newer");
      }
    },
    30_000 * ROUNDS,
  );

  test("goes over them when it carries no guard", async () => {
    const { late, words } = await overtaken(place, false);
    expect(late.statuses).toEqual([200]);
    expect(words).toBe("late");
  }, 30_000);
});

/** The PDS refused the batch for its fence, and nothing was sent again without it. */
const REFUSED = { statuses: [403], saved: { ok: false, failure: "scope_missing" } };

describe.each<Place>(["private", "friends"])("a batch to the %s page from before the fence", (place) => {
  test.each([
    ["such a sign-in", true],
    ["a newer sign-in", undefined],
  ] as const)(
    "saves nothing, and keeps the next turn, from %s, waiting while its process sleeps",
    async (_who, unfenced) => {
      const { made, words } = await member(place);
      const slow = turn({ member: made, place, text: "late", guarded: true, sleeps: true, unfenced: true });
      await until(() => slow.asleep());
      const quick = turn({
        member: made,
        place,
        text: "newer",
        guarded: true,
        sleeps: false,
        ...(unfenced && { unfenced }),
      });
      // Longer than the sleeper's lease lasts.
      await Bun.sleep(6_000);
      expect(quick.running()).toBe(true);
      expect(await words()).toBe("first");
      slow.wake();
      expect(await slow.ended()).toMatchObject(REFUSED);
      expect(await quick.ended()).toMatchObject(unfenced ? REFUSED : { statuses: [200], saved: { ok: true } });
      expect(await words()).toBe(unfenced ? "first" : "newer");
    },
    60_000,
  );
});
