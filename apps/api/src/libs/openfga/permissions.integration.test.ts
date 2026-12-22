// The permission table (domains/authz/test-permission-cases.ts) on OpenFGA and on Postgres. An implementation of the
// decision joins `IMPLEMENTATIONS` with its own `record` and `authorizer`, and answers the same cases: as the rules
// require, since only OpenFGA is let off its known defects. Fails, never skips, without OpenFGA (FGA_URL, FGA_KEY) and
// Postgres (PGHOST, PGUSER).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { grantOf, OPERATION_NAMES } from "@unset-sh/plugin-contract";
import { type Authorizer, type Principal, principalOf, type Resource } from "../../domains/authz/index.ts";
import { compareAuthorizers } from "../../domains/authz/comparison.ts";
import { createPublicPages } from "../../domains/authz/public-page.ts";
import {
  type Asker,
  EVERY_ACTION,
  type Happened,
  PERMISSION_CASES,
  type PermissionCase,
} from "../../domains/authz/test-permission-cases.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { authzLevel, readVisibility } from "../../domains/page/visibility.ts";
import { createLogger } from "../../shared/log/index.ts";
import { startTestMembers } from "../auth/test-members.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../postgres/authorizer.ts";
import { createErasedMembers } from "../postgres/erased-members.ts";
import { createMemberRows } from "../postgres/member-rows.ts";
import { createPluginInstallations } from "../postgres/plugin-installations.ts";
import { createPool } from "../postgres/pool.ts";
import { startTestPostgres } from "../postgres/test-database.ts";
import { startTestOpenFga } from "./test-store.ts";

type Implementation = {
  /** Records what happened to `did`, as the running system would before the next decision. */
  record(did: Did, happened: Happened): Promise<void>;
  readonly authorizer: Pick<Authorizer, "may">;
  /** The same decision when what it decides from cannot be reached. */
  readonly down: Pick<Authorizer, "may">;
  stop?(): Promise<void>;
};

async function onOpenFga(): Promise<Implementation> {
  const { access, down } = await startTestOpenFga(fetch);
  return {
    async record(did, happened) {
      if (happened === "signed in") {
        await access.facts.recordProfileOwner(did);
        await access.facts.recordAccountOwner(did);
      } else if (happened === "erased") await access.facts.forgetMember(did);
      else if ("page" in happened)
        await access.facts.recordProfileVisibility(did, authzLevel(readVisibility({ visibility: happened.page })));
      else {
        const { plugin, may } = happened;
        const operations = OPERATION_NAMES.filter((name) => may?.operations.includes(grantOf(name)));
        await access.plugins.project(did, plugin, may === null ? null : { enabled: may.enabled, operations });
      }
    },
    authorizer: access.authorizer,
    down: down.authorizer,
  };
}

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
  const unreachable = createPool({
    connection: { ...(await postgres.connectionAs(database, "backend")), port: 9 },
    service: "test",
    max: 1,
    connectTimeoutS: 1,
  });
  return {
    async record(did, happened) {
      if (happened === "signed in") {
        await members.signIn(did);
        await erased.returned(did, true);
      } else if (happened === "erased") {
        await createMemberRows(pool).forget({ did, userId: crypto.randomUUID(), sessionIds: [] });
        await levels.forgetMember(did);
        await postgres.sql(
          database,
          `DELETE FROM app.oauth_session WHERE did = '${did}';
           DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${did}')`,
        );
      } else if ("page" in happened)
        await levels.recordProfileVisibility(
          did,
          authzLevel(readVisibility({ visibility: happened.page })),
          await levels.readingNow(),
        );
      else if (happened.may === null) await installations.remove(did, happened.plugin);
      else {
        const { enabled, operations: granted } = happened.may;
        const operations = OPERATION_NAMES.filter((name) => granted.includes(grantOf(name)));
        await installations.save(did, happened.plugin, { enabled, operations, author: "did:web:author.test" });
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

/** `hasKnownDefects`: gives today's wrong answer where a case names one. Only OpenFGA does; it leaves with them. */
const IMPLEMENTATIONS = {
  OpenFGA: { start: onOpenFga, hasKnownDefects: true },
  Postgres: { start: onPostgres, hasKnownDefects: false },
};

const MEMBER = parseDid("did:plc:zzzzzzzzzzzzzzzzzzzzzzzz") as Did;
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
  asker === "visitor" ? principalOf(null) : principalOf({ did: asker === "owner" ? owner : MEMBER });

const resource = (owner: Did, { kind, plugin }: PermissionCase["asked"]): Resource => ({
  kind,
  id: plugin === undefined ? owner : `${owner}/${plugin}`,
});

describe.each(Object.entries(IMPLEMENTATIONS))("permissions decided by %s", (_name, { start, hasKnownDefects }) => {
  let on: Implementation;
  beforeAll(async () => {
    on = await start();
    await on.record(MEMBER, "signed in");
  });
  afterAll(() => on?.stop?.());

  const titled = (each: PermissionCase) =>
    hasKnownDefects && each.defect !== undefined
      ? `KNOWN DEFECT until ${each.defect.fixedIn}: ${each.name}: must ${each.expected}, answers ${each.defect.today}`
      : `${each.name}: ${each.expected}`;

  test.each(PERMISSION_CASES.map((each) => [titled(each), each] as const))(
    "%s",
    async (_title, { given, asker, asked, defect, ...rule }) => {
      const expected = hasKnownDefects && defect !== undefined ? defect.today : rule.expected;
      const owner = newMember();
      for (const happened of given) await on.record(owner, happened);
      expect(await on.authorizer.may(principal(asker, owner), asked.action, resource(owner, asked))).toBe(expected);
    },
  );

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
  erased: [true, false],
  erasing: [true, false],
  level: ["none", "public", "public, not verified", "signed-in", "owner-only"],
  openFga: ["nothing", "an owner", "public", "signed-in"],
} as const;
type Held = { readonly [K in keyof typeof HELD]: (typeof HELD)[K][number] };
const COMBINATIONS: readonly Held[] = HELD.account.flatMap((account) =>
  HELD.erased.flatMap((erased) =>
    HELD.erasing.flatMap((erasing) =>
      HELD.level.flatMap((level) => HELD.openFga.map((openFga) => ({ account, erased, erasing, level, openFga }))),
    ),
  ),
);

describe("reading a page whose own record says public", () => {
  const MODES = ["openfga", "compare", "postgres"] as const;
  type Pages = ReturnType<typeof createPublicPages>;
  let postgres: Awaited<ReturnType<typeof startTestPostgres>>;
  let unreachable: ReturnType<typeof createPool>;
  let pages: Record<(typeof MODES)[number], Pages>;
  let without: Record<"Postgres" | "OpenFGA", Record<"openfga" | "postgres", Pages>>;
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
    });
    const { access, down } = await startTestOpenFga(fetch);
    const onPostgres = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
    const noPostgres = createPostgresAuthorizer({ pool: unreachable, log });
    const standings = createStandings(pool, 2_000);
    const recorded = access.authorizer;
    const quiet = { counts: () => undefined, wider: () => undefined };
    pages = {
      openfga: createPublicPages({ authorizer: recorded, standings, recorded }),
      compare: createPublicPages({
        authorizer: compareAuthorizers(recorded, onPostgres.answer, quiet),
        standings,
        recorded,
      }),
      postgres: createPublicPages({ authorizer: onPostgres, standings, recorded }),
    };
    const noStandings = createStandings(unreachable);
    without = {
      Postgres: {
        openfga: createPublicPages({ authorizer: recorded, standings: noStandings, recorded }),
        postgres: createPublicPages({ authorizer: noPostgres, standings: noStandings, recorded }),
      },
      OpenFGA: {
        openfga: createPublicPages({ authorizer: down.authorizer, standings, recorded: down.authorizer }),
        postgres: createPublicPages({ authorizer: onPostgres, standings, recorded: down.authorizer }),
      },
    };
    owners = COMBINATIONS.map((held) => [newMember(), held]);
    const rows: string[] = [];
    for (const [did, { account, erased, erasing, level, openFga }] of owners) {
      if (account)
        rows.push(`WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified")
            VALUES ('', encode(sha256('${did}'), 'hex') || '@did.invalid', false) RETURNING id)
          INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
            SELECT '${did}', 'atproto', id, now() FROM u`);
      if (erased) rows.push(`INSERT INTO app.erased_member (did) VALUES ('${did}')`);
      if (erasing)
        rows.push(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${did}', now(), 'deletion')`);
      if (level !== "none")
        rows.push(`INSERT INTO app.profile_level (did, visibility, verified)
          VALUES ('${did}', '${level.split(",")[0]}', ${!level.includes("not")})`);
      if (openFga === "an owner") await access.facts.recordProfileOwner(did);
      else if (openFga !== "nothing") await access.facts.recordProfileVisibility(did, openFga);
    }
    await postgres.sql(database, rows.join(";"));
  }, 60_000);
  afterAll(async () => {
    await unreachable?.close();
    await postgres?.stop();
  });

  /** The rule, for a visitor and for a signed-in member who is not the owner. */
  const expected = (mode: (typeof MODES)[number], held: Held, asker: "visitor" | "member") => {
    if (held.erased) return "deny";
    if (!held.account) return !held.erasing && held.level === "none" && held.openFga === "nothing" ? "allow" : "deny";
    const level = mode === "postgres" ? held.level : held.openFga;
    return level === "public" || (asker === "member" && level === "signed-in") ? "allow" : "deny";
  };

  test.each(MODES)(
    "decided in %s mode, for everything unset can hold about its owner",
    async (mode) => {
      for (const asker of ["visitor", "member"] as const) {
        const wrong: object[] = [];
        for (const [owner, held] of owners) {
          const answer = await pages[mode].mayRead(principal(asker, owner), owner);
          if (answer !== expected(mode, held, asker)) wrong.push({ asker, answer, ...held });
        }
        expect(wrong).toEqual([]);
      }
    },
    30_000,
  );

  test.each(MODES)("the listing in %s mode has those a visitor may read", async (mode) => {
    const open = await pages[mode].openToVisitors(owners.map(([owner]) => owner));
    const should = owners.filter(([, held]) => expected(mode, held, "visitor") === "allow").map(([owner]) => owner);
    expect([...open].toSorted()).toEqual(should.toSorted());
    expect(should.length).toBeGreaterThan(1);
  });

  const find = (held: Held) => owners.find(([, each]) => Bun.deepEquals(each, held))?.[0] as Did;
  const nothing: Held = { account: false, erased: false, erasing: false, level: "none", openFga: "nothing" };
  const visitor = principalOf(null);

  test("without Postgres nobody is taken for a stranger to unset: unavailable, and left out of the listing", async () => {
    for (const decided of Object.values(without.Postgres)) {
      expect(await decided.mayRead(visitor, find(nothing))).toBe("unavailable");
      expect(await decided.openToVisitors([find(nothing)])).toEqual(new Set());
    }
  });

  test("without OpenFGA neither, and only what Postgres decides alone is still open", async () => {
    const member = find({ ...nothing, account: true, level: "public", openFga: "public" });
    for (const [mode, forMember] of [
      ["openfga", "unavailable"],
      ["postgres", "allow"],
    ] as const) {
      const decided = without.OpenFGA[mode];
      expect(await decided.mayRead(visitor, find(nothing))).toBe("unavailable");
      expect(await decided.mayRead(visitor, member)).toBe(forMember);
      expect(await decided.openToVisitors([find(nothing), member])).toEqual(
        new Set(forMember === "allow" ? [member] : []),
      );
    }
  });
});
