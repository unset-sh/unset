// The permission table (shared/authz/test-permission-cases.ts) on Postgres, which decides and answers every case as the
// rules require: what happened to a member goes through the code that records it in the running system. Fails, never
// skips, without Postgres (PGHOST, PGUSER).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GRANTS, grantOf, OPERATION_NAMES } from "@unset-sh/plugin-contract";
import { type Authorizer, type Principal, principalOf, type Resource } from "../../shared/authz/index.ts";
import { createPublicPages } from "../../shared/authz/public-page.ts";
import {
  type Asker,
  EVERY_ACTION,
  type Happened,
  PERMISSION_CASES,
  type PermissionCase,
} from "../../shared/authz/test-permission-cases.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { authzLevel, readVisibility } from "../../shared/documents/visibility.ts";
import { createLogger } from "../../shared/log/index.ts";
import { startTestMembers } from "../auth/test-members.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "./authorizer.ts";
import { createIndexWriter } from "./appview-ingest.ts";
import { createErasedMembers } from "./erased-members.ts";
import { createPluginInstallations } from "./plugin-installations.ts";
import { createPool } from "./pool.ts";
import { startTestPostgres } from "./test-database.ts";
import { putInstallation } from "../../modules/plugins/test-ports.ts";
import { eraseRows } from "./test-erasure.ts";
import { silent } from "./test-log.ts";

type Implementation = {
  /** Records what happened to `did`, as the running system would before the next decision. */
  record(did: Did, happened: Happened): Promise<void>;
  /** `did`, whose account was erased, signs in and has not agreed to the terms yet. */
  signInAgain(did: Did): Promise<void>;
  /** `did` signs in for the first time and has not agreed to the terms yet. */
  signInFirst(did: Did): Promise<void>;
  readonly authorizer: Pick<Authorizer, "may">;
  /** The same decision when what it decides from cannot be reached. */
  readonly down: Pick<Authorizer, "may">;
  stop(): Promise<void>;
};

/** Each thing that happens goes through the code that records it in the running system, as `backend`. */
async function onPostgres(): Promise<Implementation> {
  const postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  const members = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  const pool = await postgres.connectAs(database, "backend");
  const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
  const lock = { pool: await postgres.connectAs(database, "backend"), log };
  const erased = createErasedMembers(pool, lock, (_did, work) => work(new AbortController().signal));
  const levels = createProfileLevels(pool);
  const installations = createPluginInstallations(pool);
  const indexer = await postgres.connectAs(database, "indexer");
  const index = await createIndexWriter(indexer).takeTurn(async () => true);
  const unreachable = createPool({
    connection: { ...(await postgres.connectionAs(database, "backend")), port: 9 },
    service: "test",
    max: 1,
    connectTimeoutS: 1,
    log: silent,
  });
  return {
    signInFirst: async (did) => void (await members.signIn(did, "not agreed")),
    async signInAgain(did) {
      await members.signIn(did, "not agreed");
      await erased.returned(did, true);
    },
    async record(did, happened) {
      if (happened === "signed in") {
        await members.signIn(did);
        await erased.returned(did, true);
        await postgres.sql(database, `SELECT app.come_back('${did}')`);
      } else if (happened === "erased") {
        await eraseRows(pool, { did });
        await levels.forgetMember(did);
        await postgres.sql(
          database,
          `DELETE FROM app.oauth_session WHERE did = '${did}';
           DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${did}')`,
        );
      } else if (happened === "inactive") {
        await index.apply({
          id: 1,
          type: "identity",
          did,
          handle: "handle.invalid",
          active: false,
          status: "deactivated",
        });
      } else if ("page" in happened)
        await levels.record(did, authzLevel(readVisibility({ visibility: happened.page })), await levels.readingNow());
      else if (happened.may === null) await installations.remove(did, happened.plugin);
      else {
        const { enabled, operations: granted } = happened.may;
        const operations = OPERATION_NAMES.filter((name) => granted.includes(grantOf(name)));
        await putInstallation(installations, asUser(did), happened.plugin, {
          enabled,
          operations,
          author: "did:web:author.test",
        });
      }
    },
    authorizer: createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 }),
    down: createPostgresAuthorizer({ pool: unreachable, log }),
    async stop() {
      await unreachable.close();
      await members.close();
      await postgres.stop();
    },
  };
}

const MEMBER = parseDid("did:plc:zzzzzzzzzzzzzzzzzzzzzzzz") as Did;
/** Signed in, while the host of their own account reports it inactive. */
const INACTIVE_MEMBER = parseDid("did:plc:yyyyyyyyyyyyyyyyyyyyyyyy") as Did;
/** Deleted their account and signed in again, without agreeing to the terms so far. */
const UNAGREED_MEMBER = parseDid("did:plc:xxxxxxxxxxxxxxxxxxxxxxxx") as Did;
const NEWCOMER = parseDid("did:plc:wwwwwwwwwwwwwwwwwwwwwwww") as Did;
let made = 0;
/** A member no other case has touched, so no case sees another's facts. */
const newMember = () =>
  parseDid(
    `did:plc:${(made++)
      .toString(4)
      .replace(/./g, (d) => "abcd"[Number(d)] ?? "")
      .padStart(24, "e")}`,
  ) as Did;

const principal = (asker: Asker, owner: Did): Principal =>
  asker === "visitor"
    ? principalOf(null)
    : principalOf({
        did: { owner, member: MEMBER, inactive: INACTIVE_MEMBER, unagreed: UNAGREED_MEMBER, newcomer: NEWCOMER }[asker],
      });

const resource = (owner: Did, { kind, plugin }: PermissionCase["asked"]): Resource => ({
  kind,
  id: plugin === undefined ? owner : `${owner}/${plugin}`,
});

describe("permissions decided by Postgres", () => {
  let on: Implementation;
  beforeAll(async () => {
    on = await onPostgres();
    await on.record(MEMBER, "signed in");
    await on.record(INACTIVE_MEMBER, "signed in");
    await on.record(INACTIVE_MEMBER, "inactive");
    await on.record(UNAGREED_MEMBER, "signed in");
    await on.record(UNAGREED_MEMBER, "erased");
    await on.signInAgain(UNAGREED_MEMBER);
    await on.signInFirst(NEWCOMER);
  });
  afterAll(() => on?.stop());

  test.each(PERMISSION_CASES.map((each) => [`${each.name}: ${each.expected}`, each] as const))(
    "%s",
    async (_title, each) => {
      const { given, asker, asked } = each;
      const owner = newMember();
      for (const happened of given) await on.record(owner, happened);
      expect(await on.authorizer.may(principal(asker, owner), asked.action, resource(owner, asked))).toBe(
        each.expected,
      );
    },
  );

  test("an action nobody named is denied to everyone, the owner included", async () => {
    const owner = newMember();
    await on.record(owner, "signed in");
    await on.record(owner, { page: "public" });
    await on.record(owner, { plugin: "one", may: { enabled: true, operations: GRANTS } });
    const allowed: object[] = [];
    for (const { kind, plugin } of EVERY_ACTION)
      for (const action of ["", "own", "READ", "transfer", "toString", "__proto__"])
        for (const asker of ["owner", "member", "visitor"] as const) {
          const asked = principal(asker, owner);
          const decision = await on.authorizer.may(asked, action as never, resource(owner, { kind, plugin } as never));
          if (decision !== "deny") allowed.push({ asker, kind, action, decision });
        }
    expect(allowed).toEqual([]);
  });

  test("another action's name is no action of this resource", async () => {
    const owner = newMember();
    await on.record(owner, "signed in");
    const may = (kind: "account" | "profile", action: string) =>
      on.authorizer.may(principal("owner", owner), action as never, { kind, id: owner });
    expect(await may("account", "update")).toBe("deny");
    expect(await may("profile", "export")).toBe("deny");
  });

  test("a kind of resource nobody named is denied to everyone, the owner included", async () => {
    const owner = newMember();
    await on.record(owner, "signed in");
    await on.record(owner, { page: "public" });
    for (const asker of ["owner", "member", "visitor"] as const)
      for (const kind of ["", "group", "Profile", "toString"])
        for (const action of ["read", "update", "delete"])
          expect(
            await on.authorizer.may(principal(asker, owner), action as never, { kind, id: owner } as never),
            `${asker} ${action} ${kind}`,
          ).toBe("deny");
  });

  test("another way to write a member's DID is not that member", async () => {
    const owner = parseDid("did:web:alice.example.com") as Did;
    await on.record(owner, "signed in");
    await on.record(owner, { plugin: "one", may: { enabled: true, operations: GRANTS } });
    const may = (asker: Did, of: Did) =>
      Promise.all(
        EVERY_ACTION.map((asked) => on.authorizer.may(principalOf({ did: asker }), asked.action, resource(of, asked))),
      );
    expect(new Set(await may(owner, owner))).toEqual(new Set(["allow"]));
    for (const other of [
      "did:web:alice%2Eexample.com",
      "did:web:alice.example.com%3A",
      "did:web:alice.example.com:",
      "did:web:alice.example.com.",
      "did:web:Alice.example.com",
      "DID:web:alice.example.com",
      " did:web:alice.example.com",
    ]) {
      // No request gets this far with one. The decision does not lean on that.
      expect(parseDid(other)).toBeNull();
      expect(new Set(await may(other as Did, owner)), other).toEqual(new Set(["deny"]));
      expect(new Set(await may(owner, other as Did)), other).toEqual(new Set(["deny"]));
      expect(new Set(await may(other as Did, other as Did)), other).toEqual(new Set(["deny"]));
    }
  });

  test("with nothing to decide from, no action is allowed or denied to anyone", async () => {
    const owner = newMember();
    for (const asked of EVERY_ACTION) {
      for (const asker of ["owner", "member", "visitor"] as const) {
        const decision = await on.down.may(principal(asker, owner), asked.action, resource(owner, asked));
        expect({ asker, action: asked.action, decision }).toEqual({
          asker,
          action: asked.action,
          decision: "unavailable",
        });
      }
    }
  });
});

/** What unset.sh can hold about the owner of a page whose own record says public, in every combination. */
const HELD = {
  account: [true, false],
  agreed: [true, false],
  erased: [true, false],
  erasing: [true, false],
  inactive: [true, false],
  level: ["none", "public", "public, not verified", "signed-in", "owner-only"],
} as const;
type Held = { readonly [K in keyof typeof HELD]: (typeof HELD)[K][number] };
const COMBINATIONS: readonly Held[] = HELD.account.flatMap((account) =>
  // Without an account there is nobody to agree.
  HELD.agreed
    .filter((agreed) => account || !agreed)
    .flatMap((agreed) =>
      HELD.erased.flatMap((erased) =>
        HELD.erasing.flatMap((erasing) =>
          HELD.inactive.flatMap((inactive) =>
            HELD.level.map((level) => ({ account, agreed, erased, erasing, inactive, level })),
          ),
        ),
      ),
    ),
);

describe("reading a page whose own record says public", () => {
  type Pages = ReturnType<typeof createPublicPages>;
  let postgres: Awaited<ReturnType<typeof startTestPostgres>>;
  let unreachable: ReturnType<typeof createPool>;
  let pages: Pages;
  /** The same where what is asked about the owner, or about their page, cannot be read. */
  let without: Record<"their standing" | "a decision", Pages>;
  let owners: readonly (readonly [Did, Held])[];

  beforeAll(async () => {
    postgres = await startTestPostgres();
    const database = await postgres.migratedDatabase();
    const pool = await postgres.connectAs(database, "backend");
    const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
    unreachable = createPool({
      connection: { ...(await postgres.connectionAs(database, "backend")), port: 9 },
      service: "test",
      max: 1,
      connectTimeoutS: 1,
      log: silent,
    });
    const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
    const standings = createStandings(pool, 2_000);
    pages = createPublicPages({ authorizer, standings });
    without = {
      "their standing": createPublicPages({ authorizer, standings: createStandings(unreachable) }),
      "a decision": createPublicPages({ authorizer: createPostgresAuthorizer({ pool: unreachable, log }), standings }),
    };
    owners = COMBINATIONS.map((held) => [newMember(), held]);
    const rows: string[] = [];
    for (const [did, { account, agreed, erased, erasing, inactive, level }] of owners) {
      if (account)
        rows.push(`WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified", "legalAcceptedAt")
            VALUES ('', encode(sha256('${did}'), 'hex') || '@did.invalid', false, ${agreed ? "now()" : "NULL"})
            RETURNING id)
          INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
            SELECT '${did}', 'atproto', id, now() FROM u`);
      if (erased) rows.push(`INSERT INTO app.erased_member (did) VALUES ('${did}')`);
      if (erasing)
        rows.push(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${did}', now(), 'deletion')`);
      if (inactive)
        rows.push(`INSERT INTO appview.account (did, handle, active, status, updated_at)
          VALUES ('${did}', 'handle.invalid', false, 'suspended', now())`);
      if (level !== "none")
        rows.push(`INSERT INTO app.profile_level (did, visibility, verified)
          VALUES ('${did}', '${level.split(",")[0]}', ${!level.includes("not")})`);
    }
    await postgres.sql(database, rows.join(";"));
  }, 60_000);
  afterAll(async () => {
    await unreachable?.close();
    await postgres?.stop();
  });

  /** The rule, for a visitor and for a signed-in member who is not the owner. */
  const expected = (held: Held, asker: "visitor" | "member") => {
    if (held.erased || held.erasing) return "deny";
    // Someone unset knows nothing about whose account is inactive has no page to read (atproto/public-profile.ts).
    if (!held.account) return held.level === "none" ? "allow" : "deny";
    if (held.inactive) return "deny";
    return held.level === "public" || (asker === "member" && held.level === "signed-in") ? "allow" : "deny";
  };

  test.each(["visitor", "member"] as const)("by a %s, for everything unset can hold about its owner", async (asker) => {
    const wrong: object[] = [];
    for (const [owner, held] of owners) {
      const answer = await pages.mayRead(principal(asker, owner), owner, "public");
      if (answer !== expected(held, asker)) wrong.push({ asker, answer, ...held });
    }
    expect(wrong).toEqual([]);
  });

  test("the listing has those a visitor may read", async () => {
    const open = await pages.openToVisitors(owners.map(([owner]) => owner));
    const should = owners.filter(([, held]) => expected(held, "visitor") === "allow").map(([owner]) => owner);
    expect([...open].toSorted()).toEqual(should.toSorted());
    expect(should.length).toBeGreaterThan(1);
  });

  test("who is inactive, erased or has not agreed to the terms reads as a visitor, whatever else closes their own page", async () => {
    const wrong: object[] = [];
    for (const [reader, held] of owners) {
      if (!held.account) continue;
      const answer = await pages.readsAs(reader);
      if (answer !== (held.inactive || held.erased || held.erasing || !held.agreed ? "visitor" : "member"))
        wrong.push({ answer, ...held });
    }
    expect(wrong).toEqual([]);
  });

  const find = (held: Held) => owners.find(([, each]) => Bun.deepEquals(each, held))?.[0] as Did;
  const nothing: Held = {
    account: false,
    agreed: false,
    erased: false,
    erasing: false,
    inactive: false,
    level: "none",
  };
  const visitor = principalOf(null);

  test.each(["visitor", "member"] as const)(
    "that someone unset knows nothing about keeps for signed-in members stays closed to a %s",
    async (asker) => {
      const owner = find(nothing);
      expect(await pages.mayRead(principal(asker, owner), owner, "signed-in")).toBe("deny");
    },
  );

  test("when their standing cannot be read nobody is taken for a stranger to unset, nor listed", async () => {
    const decided = without["their standing"];
    for (const owner of [find(nothing), find({ ...nothing, account: true, agreed: true, level: "public" })])
      expect(await decided.mayRead(visitor, owner, "public")).toBe("unavailable");
    expect(await decided.openToVisitors(owners.map(([owner]) => owner))).toEqual(new Set());
  });

  test("a standing this version does not know opens nothing", async () => {
    const [owner, member] = [find(nothing), find({ ...nothing, account: true, agreed: true, level: "public" })];
    const decided = createPublicPages({
      authorizer: { may: () => Promise.resolve("allow") },
      standings: async (asked) => new Map(asked.map((did) => [did, "suspended" as never])),
    });
    for (const did of [owner, member]) {
      expect(await decided.mayOpen(did)).toBe("unavailable");
      expect(await decided.mayRead(visitor, did, "public")).toBe("unavailable");
      expect(await decided.mayRead(visitor, did, "signed-in")).toBe("unavailable");
    }
    expect(await decided.openToVisitors([owner, member])).toEqual(new Set());
  });

  test("when no decision can be had a member's page is not shown, nor listed", async () => {
    const decided = without["a decision"];
    const member = find({ ...nothing, account: true, agreed: true, level: "public" });
    expect(await decided.mayRead(visitor, member, "public")).toBe("unavailable");
    expect(await decided.openToVisitors([member])).toEqual(new Set());
  });
});
