// A new member's limits as the API wires them (wireModeration), over real Postgres: whose friendship counts, and a report
// that comes while their limits are looked at. Their server, their records and the network are fakes.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { type AuthDatabase, createAuthDatabase } from "../libs/auth/database.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { silent } from "../libs/postgres/test-log.ts";
import type { State } from "../modules/graph/types.ts";
import type { Did } from "../shared/identity/index.ts";
import { wireModeration } from "./moderation.ts";

const ME = `did:plc:${"a".repeat(24)}` as Did;
const FRIEND = `did:plc:${"b".repeat(24)}` as Did;

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let authDatabase: AuthDatabase;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log: silent,
  });
}, 60_000);
afterAll(async () => {
  await authDatabase?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  await postgres.empty(database);
  const [, friend = ""] = await signUp((text) => postgres.sql(database, text), ME, FRIEND);
  await postgres.sql(
    database,
    `UPDATE auth."user" SET "createdAt" = now() - interval '60 days' WHERE id = '${friend}'`,
  );
});

const page = { ok: true, visibility: "public", cards: [{}], profile: { displayName: "Me", description: "Here" } };

/** An agent whose server passes every report on to the moderation service, which takes it. */
const THEIR_AGENT = {
  withProxy: () => ({ com: { atproto: { moderation: { createReport: async () => undefined } } } }),
};

/** `sides`: what each one's own record says of the friendship. `listed`: the friends ME's own list names. */
async function wired(sides: Record<string, State>, listed: () => Promise<readonly Did[]> = async () => [FRIEND]) {
  type Args = Parameters<typeof wireModeration>;
  const stores = {
    config: {
      BETTER_AUTH_SECRET: { reveal: () => "a-secret-for-this-test-alone-32-bytes" },
      MODERATION_SERVICE_DID: "did:web:ozone.test",
      TEXT_CLASSIFIER_LABELS: [],
      TEXT_CLASSIFIER_CHILD_LABELS: [],
    },
    log: silent,
    pool,
    authDatabase,
    guard: {},
    pdsCall: async (_: unknown, __: Did, work: (agent: unknown) => Promise<unknown>) => ({
      kind: "ok",
      value: await work(THEIR_AGENT),
    }),
    publicProfiles: { read: async () => page },
  } as unknown as Args[0];
  const graph = {
    memberLists: { list: async () => ({ ok: true, value: await listed() }) },
    graph: { side: async (me: Did) => ({ ok: true, value: sides[me] ?? "none" }) },
  } as unknown as Args[1];
  return (await wireModeration(stores, graph, { serviceReports: undefined } as unknown as Args[2])).routes;
}
const stateOf = (did: Did) => postgres.sql(database, `SELECT state FROM app.member_trust WHERE did = '${did}'`);

test("a friendship counts once both of them accepted it, each by their own record", async () => {
  const answers: Record<string, readonly [State, State]> = {
    "only ME's list names them": ["none", "none"],
    "only ME's record says so": ["accepted", "none"],
    "they have not answered": ["accepted", "pending"],
    "both accepted": ["accepted", "accepted"],
  };
  const counted: string[] = [];
  for (const [name, [mine, theirs]] of Object.entries(answers)) {
    const { trust } = await wired({ [ME]: mine, [FRIEND]: theirs });
    const { ways, standing } = await trust.review(ME);
    expect(ways.filledPage).toBe(true);
    expect(standing.limited).toBe(!ways.friend);
    if (ways.friend) counted.push(name);
  }
  expect(counted).toEqual(["both accepted"]);
  expect(await stateOf(ME)).toBe("lifted");
});

test("a report sent while the limits are looked at holds them, though the look would have lifted them", async () => {
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<readonly Did[]>();
  const { trust, report } = await wired({ [ME]: "accepted", [FRIEND]: "accepted" }, () => {
    asked.resolve();
    return answer.promise;
  });
  const review = trust.review(ME);
  await asked.promise;
  expect(await report?.(FRIEND, { kind: "account", did: ME }, "spam", undefined)).toEqual({ ok: true });
  answer.resolve([FRIEND]);
  expect((await review).standing.limited).toBe(true);
  expect(await stateOf(ME)).toBe("held");
});
