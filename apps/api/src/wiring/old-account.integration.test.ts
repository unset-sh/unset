// A member deletes their account and signs up again while something of the old one is still under way: a request, or a
// job. Over real Postgres, the real sessions and OAuth client; their PDS stands in.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import type { SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { createGroupGrantStores } from "../libs/postgres/group-grants.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { createPageUnpublished } from "../libs/postgres/page-unpublished.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { askedBy, withAsker, workingFor } from "../shared/identity/index.ts";
import { did as MEMBER } from "../libs/atproto/oauth/test-oauth-server.ts";
import { memberGrants, sealer, silent } from "./test-member-grants.ts";

const GROUP = `did:plc:${"g".repeat(24)}`;
let postgres: TestPostgres;
let database: string;
let backend: Pool;
const admin = (text: string) => postgres.sql(database, text);
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend", 4);
});
afterAll(() => postgres.stop());
beforeEach(async () => {
  await postgres.empty(database);
  await signUp(admin, MEMBER);
});

const userOf = async (did: string) =>
  (await admin(`SELECT "userId" FROM auth.account WHERE "accountId" = '${did}'`)) || null;

/** The member's sign-in, and what their PDS is asked to write. */
async function signedIn() {
  const server = standInServer();
  const writes: string[] = [];
  const answer = async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/xrpc/")) return server.answer(request);
    if (request.method === "POST") writes.push(pathname);
    return Response.json({
      uri: `at://${MEMBER}/x.y.z/a`,
      cid: "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a",
    });
  };
  const grants = await memberGrants(
    { pool: backend, lockPool: backend, signInLockPool: backend },
    { answer },
    undefined,
    undefined,
    userOf,
  );
  const signIn = async () => {
    await grants.client.authorize(PDS, { scope: SCOPE });
    await grants.client.callback(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
  };
  await signIn();
  const write = () =>
    grants.pdsCall(
      null,
      MEMBER,
      (agent) => agent.com.atproto.repo.putRecord({ repo: MEMBER, collection: "x.y.z", rkey: "a", record: {} }),
      { idempotent: true },
    );
  const deletedAndBack = async () => {
    await grants.signInLock.tokenSets.del(MEMBER);
    await admin(`DELETE FROM auth."user"`);
    await signUp(admin, MEMBER);
    await signIn();
  };
  return { write, writes, deletedAndBack };
}
type Member = Awaited<ReturnType<typeof signedIn>>;

const grant = {
  authMethod: { method: "private_key_jwt", kid: "held" },
  dpopJwk: {},
  tokenSet: { sub: GROUP },
} as unknown as SavedSession;
const WORK: readonly [string, (member: Member) => Promise<unknown>, () => Promise<string>][] = [
  [
    "a record on their PDS",
    async ({ write }) => {
      const result = await write();
      if (result.kind !== "ok") throw new Error(result.kind);
    },
    async () => "",
  ],
  [
    "a grant on a community",
    () =>
      createGroupGrantStores<SavedSession>({ pool: backend, sealer, log: silent })
        .forMember(MEMBER)
        .set(GROUP, grant, performance.now() + 300),
    () => admin("SELECT count(*) FROM app.group_grant"),
  ],
  [
    "a page closed to people",
    () =>
      createPageNarrowings(backend).begin(MEMBER, {
        card: "",
        level: "only-me",
        ownLevel: null,
        withPage: false,
        sourceCid: null,
      }),
    () => admin("SELECT count(*) FROM app.page_narrowing"),
  ],
  [
    "a publication owed",
    () => createPageUnpublished(backend).expect(MEMBER),
    () => admin("SELECT count(*) FROM app.page_unpublished"),
  ],
];

test.each(WORK)(
  "%s: refused to a request and a job of the old account, made for the new one",
  async (_what, work, kept) => {
    const member = await signedIn();
    const old = { did: MEMBER, userId: await userOf(MEMBER) };
    const [began, back] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const request = withAsker(async () => {
      askedBy(old);
      began.resolve();
      await back.promise;
      return work(member).then(
        () => "made",
        () => "refused",
      );
    });
    const job = workingFor(old, async () => {
      await back.promise;
      return work(member).then(
        () => "made",
        () => "refused",
      );
    });
    await began.promise;
    await member.deletedAndBack();
    back.resolve();
    expect(await Promise.all([request, job])).toEqual(["refused", "refused"]);
    expect(member.writes).toEqual([]);
    expect(await kept()).toBeOneOf(["", "0"]);

    const now = { did: MEMBER, userId: await userOf(MEMBER) };
    await workingFor(now, () => work(member));
  },
);
