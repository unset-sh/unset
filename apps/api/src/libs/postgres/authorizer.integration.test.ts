// What the Postgres decision does beside a change, during an erasure and when the database is slow, as the API's own
// role. The rules themselves are in shared/authz/test-permission-cases.ts, which
// permissions.integration.test.ts runs on it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ownProfile, principalOf, type ProfileVisibility } from "../../shared/authz/index.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { createProfileVisibility } from "../../modules/profile/operations.ts";
import { createLogger } from "../../shared/log/index.ts";
import { startTestMembers } from "../auth/test-members.ts";
import { countProfileLevels, createPostgresAuthorizer, createProfileLevels, createStandings } from "./authorizer.ts";
import { createErasedMembers } from "./erased-members.ts";
import { eraseRows } from "./test-erasure.ts";
import { createPageNarrowings } from "./page-narrowings.ts";
import { createPluginInstallations } from "./plugin-installations.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { putInstallation } from "../../modules/plugins/test-ports.ts";

let postgres: TestPostgres;
let database: string;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let pool: Pool;
let lockPool: Pool;
let authorizer: ReturnType<typeof createPostgresAuthorizer>;
let levels: ReturnType<typeof createProfileLevels>;
const lines: string[] = [];
const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: (line) => void lines.push(line),
});
const admin = (text: string) => postgres.sql(database, text);

const VISITOR = principalOf(null);
/** Three states of a repo, oldest first. */
const REVISIONS = ["3n3nteahpxc2a", "3n3nteahpxc2b", "3n3nteahpxc2c"] as const;
let made = 0;
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const newDid = () => {
  const own = `${LETTERS[made % 26] ?? ""}${LETTERS[Math.floor(made / 26)] ?? ""}`;
  made += 1;
  return parseDid(`did:plc:${own}${"a".repeat(22)}`) as Did;
};
const record = async (did: Did, level: ProfileVisibility, on = levels) => on.record(did, level, await on.readingNow());
const forget = (did: Did) => eraseRows(pool, { did });
/** A member who signed in and whose page is recorded at `level`. */
async function member(level?: "public" | "signed-in" | "owner-only"): Promise<Did> {
  const did = newDid();
  await members.signIn(did);
  if (level !== undefined) await record(did, level);
  return did;
}
const read = (did: Did) => authorizer.may(VISITOR, "read", ownProfile(did));

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  members = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  pool = await postgres.connectAs(database, "backend", 8);
  lockPool = await postgres.connectAs(database, "backend");
  authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  levels = createProfileLevels(pool);
});
afterAll(async () => {
  await members?.close();
  await postgres?.stop();
});

/**
 * Makes `change` in a transaction left open, decides, commits, decides again: the first answer is the one from before,
 * given without waiting for the change; the second follows it.
 */
async function around(change: (tx: Pool) => PromiseLike<unknown>, decide: () => Promise<string>) {
  const connection = await pool.reserve();
  try {
    await connection`BEGIN`;
    await change(connection);
    const during = await decide();
    await connection`COMMIT`;
    return [during, await decide()];
  } finally {
    await connection.release();
  }
}

describe("a decision beside a change", () => {
  test("a narrowing holds from its commit on", async () => {
    const did = await member("public");
    expect(
      await around(
        (tx) => record(did, "owner-only", createProfileLevels(tx)),
        () => read(did),
      ),
    ).toEqual(["allow", "deny"]);
  });

  test("a withdrawn, switched off or removed grant holds from its commit on", async () => {
    const did = await member();
    const store = createPluginInstallations(pool);
    const granted = { enabled: true, operations: ["sh.unset.plugin.notify"], author: "did:web:author.test" } as const;
    const decide = () =>
      authorizer.may(principalOf({ did }), "notify", {
        kind: "installation",
        id: `${did}/one`,
      });
    for (const change of [
      (tx: Pool) => putInstallation(createPluginInstallations(tx), asUser(did), "one", { ...granted, operations: [] }),
      (tx: Pool) => putInstallation(createPluginInstallations(tx), asUser(did), "one", { ...granted, enabled: false }),
      (tx: Pool) => createPluginInstallations(tx).remove(did, "one"),
    ]) {
      await putInstallation(store, asUser(did), "one", granted);
      expect(await around(change, decide)).toEqual(["allow", "deny"]);
    }
  });

  test("an erasure holds from its commit on, for the owner too", async () => {
    const did = await member("public");
    const decide = async () =>
      `${await read(did)} ${await authorizer.may(principalOf({ did }), "export", { kind: "account", id: did })}`;
    await admin(`INSERT INTO app.erasure_pending (did, next_at) VALUES ('${did}', now())`);
    expect(await around((tx) => tx`INSERT INTO app.erased_member (did) VALUES (${did})`, decide)).toEqual([
      "deny allow",
      "deny deny",
    ]);
  });

  test("under load, no decision begun after a narrowing allows, and each begun during it is a plain answer", async () => {
    const did = await member("public");
    let narrowed = false;
    const answers: { after: boolean; answer: string }[] = [];
    const reader = async () => {
      // Until each reader has asked ten times after the change, however fast the machine is.
      for (let later = 0; later < 10;) {
        const after = narrowed;
        answers.push({ after, answer: await read(did) });
        if (after) later += 1;
      }
    };
    await Promise.all([
      ...Array.from({ length: 5 }, reader),
      (async () => {
        await Bun.sleep(10);
        // Also when it fails, or the readers would never stop.
        await record(did, "owner-only").finally(() => {
          narrowed = true;
        });
      })(),
    ]);
    const after = answers.filter((each) => each.after).map((each) => each.answer);
    expect(after.length).toBeGreaterThan(0);
    expect(new Set(after)).toEqual(new Set(["deny"]));
    expect(answers.map((each) => each.answer)).not.toContain("unavailable");
  });
});

describe("a member being erased", () => {
  test("from the moment it is on record only they see anything of theirs, until it is off the record again", async () => {
    const did = await member("public");
    await putInstallation(createPluginInstallations(pool), asUser(did), "one", {
      enabled: true,
      operations: ["sh.unset.plugin.notify"],
      author: "did:web:author.test",
    });
    const [owner, other] = [principalOf({ did }), principalOf({ did: newDid() })];
    const [page, account] = [ownProfile(did), { kind: "account", id: did } as const];
    const seen = async () => ({
      visitor: await read(did),
      member: await authorizer.may(other, "read", page),
      card: await authorizer.may(other, "read_signed_in", page),
      plugin: await authorizer.may(owner, "notify", { kind: "installation", id: `${did}/one` }),
      standing: (await createStandings(pool)([did])).get(did),
      theirs: [await authorizer.may(owner, "read", page), await authorizer.may(owner, "delete", account)],
    });
    const open = { visitor: "allow", member: "allow", card: "allow", plugin: "allow", standing: "member" } as const;
    expect(await seen()).toEqual({ ...open, theirs: ["allow", "allow"] });
    for (const kind of ["deletion", "abandoned"] as const) {
      await admin(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${did}', now(), '${kind}')`);
      // A step of it failed, so all their rows are still here and it waits for its retry.
      expect(await seen()).toEqual({
        visitor: "deny",
        member: "deny",
        card: "deny",
        plugin: "deny",
        standing: "leaving",
        theirs: ["allow", "allow"],
      });
      await admin(`DELETE FROM app.erasure_pending WHERE did = '${did}'`);
      expect(await seen()).toEqual({ ...open, theirs: ["allow", "allow"] });
    }
  });

  const erasures = () =>
    createErasedMembers(pool, { pool: lockPool, log }, (_did, work) => work(new AbortController().signal));

  test("their page is closed as soon as their rows go, while the account is still there and theirs", async () => {
    const did = await member("public");
    await forget(did);
    expect(await admin(`SELECT count(*) FROM app.member WHERE did = '${did}'`)).toBe("1");
    expect(await read(did)).toBe("deny");
    expect(await authorizer.may(principalOf({ did }), "update", ownProfile(did))).toBe("deny");
    // Signed up again and not agreed to the terms, they can still take their data or delete the account.
    expect(await authorizer.may(principalOf({ did }), "delete", { kind: "account", id: did })).toBe("allow");
    expect(
      await authorizer.may(principalOf({ did: `did:plc:${"z".repeat(24)}` as Did }), "delete", {
        kind: "account",
        id: did,
      }),
    ).toBe("deny");
  });

  test("a level recorded after it is not kept; one that slipped in beside it never opens the page, even once they return", async () => {
    const did = await member("public");
    await forget(did);
    await record(did, "public");
    expect(await admin(`SELECT count(*) FROM app.profile_level WHERE did = '${did}'`)).toBe("0");
    await admin(`INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${did}', 'public', true)`);
    expect(await read(did)).toBe("deny");
    const erased = erasures();
    await erased.returned(did, true);
    await admin(`SELECT app.come_back('${did}')`);
    expect(await read(did)).toBe("deny");
    expect(await authorizer.may(principalOf({ did }), "update", ownProfile(did))).toBe("allow");
    // An ordinary sign-in, with no erasure behind it, keeps the level.
    await record(did, "public");
    await erased.returned(did, false);
    expect(await read(did)).toBe("allow");
  });

  test("after a restore no page opens before its repo is as new as what is known, nor a held one before its member chooses", async () => {
    const [held, other] = [await member("public"), await member("public")];
    // As packages/db/src/level-restore-cli.ts leaves it: no level counts, the index is empty, and what it knows as
    // deleted stays. Both PDS repos came back as they were before that delete.
    await admin(`UPDATE app.profile_level SET verified = false WHERE did IN ('${held}', '${other}');
      INSERT INTO app.page_narrowing (did, card, level, state, due_at) VALUES ('${held}', '', 'owner-only', 'conflict', now());
      INSERT INTO appview.deletion (did, rev) VALUES ('${held}', '${REVISIONS[1]}'), ('${other}', '${REVISIONS[1]}')`);
    let rev: string = REVISIONS[0];
    const pages = createProfileVisibility({
      active: async () => true,
      store: {
        latestCommit: async () => ({ ok: true, cid: "head", rev }),
        loadPage: async () => ({ ok: true, value: { visibility: "public" } }),
        loadCard: async () => ({ ok: false, failure: "not_found" }),
        listRecords: async () => ({ ok: true, records: [] }),
        applyWrites: async () => ({ ok: true, cid: "next", results: [] }) as never,
      },
      narrowings: createPageNarrowings(pool),
      facts: {
        readingNow: () => levels.readingNow(),
        recordProfileVisibility: (...level) => levels.record(...level),
        narrowProfileVisibility: (...level: Parameters<typeof levels.narrow>) => levels.narrow(...level),
      },
      now: () => "2026-12-22T12:00:00.000Z",
      pause: async () => undefined,
    });
    const both = async () => [await read(held), await read(other)];
    await Promise.all([pages.sync(held), pages.sync(other)]);
    expect(await both()).toEqual(["deny", "deny"]);
    // Their next write is newer than all that is known.
    rev = REVISIONS[2];
    await Promise.all([pages.sync(held), pages.sync(other)]);
    expect(await both()).toEqual(["deny", "allow"]);
    expect(await pages.set(held, "public")).toMatchObject({ ok: true, visibility: "public" });
    expect(await both()).toEqual(["allow", "allow"]);
  });

  test.each([
    ["signed up again", true],
    ["came back before their old account went", false],
  ] as const)("a level read before it is not recorded once they %s", async (_how, signedUp) => {
    const did = await member("public");
    const [reading, resume] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const pages = createProfileVisibility({
      active: async () => true,
      store: {
        latestCommit: async () => ({ ok: true, cid: "head" }),
        loadPage: async () => {
          reading.resolve(undefined);
          await resume.promise;
          return { ok: true, value: { visibility: "public" } };
        },
        loadCard: async () => ({ ok: false, failure: "not_found" }),
        listRecords: async () => ({ ok: true, records: [] }),
        applyWrites: async () => ({ ok: false, failure: "pds_unreachable" }),
      },
      narrowings: createPageNarrowings(pool),
      facts: {
        readingNow: () => levels.readingNow(),
        recordProfileVisibility: (...level) => levels.record(...level),
        narrowProfileVisibility: (...level: Parameters<typeof levels.narrow>) => levels.narrow(...level),
      },
      now: () => "2026-12-22T12:00:00.000Z",
      pause: async () => undefined,
    });
    const syncing = pages.sync(did);
    await reading.promise;
    await forget(did);
    if (signedUp) {
      await admin(`DELETE FROM app.oauth_session WHERE did = '${did}';
        DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${did}')`);
      await members.signIn(did);
    }
    await erasures().returned(did, signedUp);
    await admin(`SELECT app.come_back('${did}')`);
    resume.resolve(undefined);
    await syncing;
    expect(await read(did)).toBe("deny");
    // Read again since they came back, the same level is theirs to have.
    expect(await pages.sync(did)).toBe(true);
    expect(await read(did)).toBe("allow");
  });

  test("work of the erasure that ends after they came back leaves the level of the page they have now", async () => {
    const did = await member("public");
    await forget(did);
    await erasures().returned(did, true);
    await admin(`SELECT app.come_back('${did}')`);
    await record(did, "public");
    await levels.forgetMember(did);
    expect(await read(did)).toBe("allow");
  });

  test("a level still held for an erased member is deleted", async () => {
    const did = await member("public");
    await admin(`INSERT INTO app.erased_member (did) VALUES ('${did}')`);
    await levels.forgetMember(did);
    expect(await admin(`SELECT count(*) FROM app.profile_level WHERE did = '${did}'`)).toBe("0");
  });

  test("an account that is gone closes the page, with or without a record of the erasure", async () => {
    const did = await member("public");
    await admin(`DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${did}')`);
    expect(await read(did)).toBe("deny");
  });
});

/** The member's page as the index has it. */
const index = (did: Did, page: object) =>
  admin(`INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
    VALUES ('${did}', 'sh.unset.actor.page', 'self', 'c', '3n3nteahpxc2o', '${JSON.stringify(page)}')`);

describe("a page held to the index", () => {
  test.each([
    { recorded: "public", page: { visibility: "signed-in" }, held: "signed-in" },
    { recorded: "public", page: { visibility: "friends" }, held: "owner-only" },
    { recorded: "signed-in", page: { visibility: "only-me" }, held: "owner-only" },
    { recorded: "public", page: { visibility: "" }, held: "owner-only" },
    { recorded: "signed-in", page: { visibility: "public" }, held: "signed-in" },
    { recorded: "owner-only", page: { visibility: "public" }, held: "owner-only" },
    { recorded: "owner-only", page: { visibility: "signed-in" }, held: "owner-only" },
    { recorded: "signed-in", page: {}, held: "signed-in" },
    { recorded: "public", page: undefined, held: "public" },
  ] as const)("$recorded with $page there is $held", async ({ recorded, page, held }) => {
    const did = await member(recorded);
    if (page !== undefined) await index(did, page);
    await levels.closeAsIndexed(did);
    expect((await levels.held(did))?.visibility).toBe(held);
  });

  test("a page nobody has confirmed closes and never opens, and the index does not count as having it", async () => {
    const [open, closed] = [await member("public"), await member("owner-only")];
    const before = await countProfileLevels(pool);
    await index(open, { visibility: "only-me" });
    await index(closed, { visibility: "public" });
    await admin(`UPDATE appview.record SET unconfirmed = true WHERE did IN ('${open}', '${closed}')`);
    for (const did of [open, closed]) {
      await levels.closeAsIndexed(did);
      expect((await levels.held(did))?.visibility).toBe("owner-only");
    }
    expect((await countProfileLevels(pool)).unindexed).toBe(before.unindexed);
  });

  test("the page counts as unread since it was last read, not since it was held to the index", async () => {
    const did = await member("public");
    const from = (await levels.held(did))?.from;
    await index(did, { visibility: "signed-in" });
    await levels.closeAsIndexed(did);
    expect(await levels.held(did)).toEqual({ visibility: "signed-in", from: from ?? "" });
    await admin(`UPDATE app.profile_level SET read_at = read_at - interval '25 hours' WHERE did = '${did}'`);
    expect(await levels.closeUnread(did)).toBe(true);
  });
});

describe("a level copied from the index", () => {
  const copied = async (level: ProfileVisibility) => {
    const did = await member();
    await admin(`INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${did}', '${level}', false)`);
    return did;
  };
  const stranger = principalOf({ did: parseDid(`did:plc:${"z".repeat(24)}`) as Did });

  test("opens the page to nobody but its owner until the record confirms it", async () => {
    const did = await copied("public");
    const asked = [
      [VISITOR, "read"],
      [stranger, "read"],
      [stranger, "read_signed_in"],
    ] as const;
    for (const [who, action] of asked) expect(await authorizer.may(who, action, ownProfile(did))).toBe("deny");
    expect(await authorizer.may(principalOf({ did }), "read", ownProfile(did))).toBe("allow");
    await record(did, "public");
    for (const [who, action] of asked) expect(await authorizer.may(who, action, ownProfile(did))).toBe("allow");
  });

  test("is counted apart from those confirmed and those missing, erased members and outsiders in none", async () => {
    const before = await countProfileLevels(pool);
    await copied("public");
    await index(await member("public"), {});
    await member();
    await forget(await member("public"));
    await admin(`INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${newDid()}', 'public', true)`);
    const after = await countProfileLevels(pool);
    expect({
      verified: after.verified - before.verified,
      unverified: after.unverified - before.unverified,
      missing: after.missing - before.missing,
      unindexed: after.unindexed - before.unindexed,
    }).toEqual({ verified: 1, unverified: 1, missing: 1, unindexed: 2 });
  });
});

describe("no answer from the database", () => {
  test("a read held up past the deadline is unavailable, says nothing of whom, and leaves the pool usable", async () => {
    const did = await member("public");
    const hurried = createPostgresAuthorizer({ pool, log, timeoutMs: 100 });
    lines.length = 0;
    const blocked = admin(`BEGIN; LOCK TABLE app.profile_level IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(1.5); COMMIT`);
    const locked =
      "SELECT count(*) FROM pg_locks WHERE relation = 'app.profile_level'::regclass AND mode = 'AccessExclusiveLock' AND granted";
    while ((await admin(locked)) !== "1") await Bun.sleep(10);
    const started = performance.now();
    expect(await hurried.may(VISITOR, "read", ownProfile(did))).toBe("unavailable");
    expect(performance.now() - started).toBeLessThan(400);
    await blocked;
    expect(lines.join()).not.toContain("did:");
    expect(lines).toHaveLength(1);
    expect(await hurried.may(VISITOR, "read", ownProfile(did))).toBe("allow");
  });

  test("an id that names no member is denied without asking", async () => {
    const closed = createPostgresAuthorizer({ pool: { options: {} } as Pool, log });
    for (const [kind, id] of [
      ["profile", "ada.test"],
      ["account", ""],
      ["installation", "one"],
      ["installation", "/one"],
    ] as const)
      expect(await closed.may(principalOf(null), "read", { kind, id })).toBe("deny");
  });
});

describe("who may read and write what the decision is made from", () => {
  const VERBS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"] as const;
  /** What Postgres refuses or runs; the statements touch no row. */
  const STATEMENTS: Record<string, Partial<Record<(typeof VERBS)[number], string>>> = {
    "app.profile_level": {
      SELECT: "SELECT did, visibility FROM app.profile_level WHERE false",
      INSERT:
        "INSERT INTO app.profile_level (did, visibility, verified) SELECT 'did:plc:x', 'public', true WHERE false",
      UPDATE: "UPDATE app.profile_level SET visibility = 'public' WHERE false",
      DELETE: "DELETE FROM app.profile_level WHERE false",
      TRUNCATE: "TRUNCATE app.profile_level",
    },
    "app.member": {
      SELECT: "SELECT did FROM app.member WHERE false",
      INSERT: "INSERT INTO app.member (did) SELECT 'did:plc:x' WHERE false",
      UPDATE: "UPDATE app.member SET did = 'x' WHERE false",
      DELETE: "DELETE FROM app.member WHERE false",
    },
    "auth.account": {
      SELECT: `SELECT "accountId" FROM auth.account WHERE false`,
      INSERT: `INSERT INTO auth.account ("accountId") SELECT 'x' WHERE false`,
      UPDATE: `UPDATE auth.account SET "accountId" = 'x' WHERE false`,
      DELETE: "DELETE FROM auth.account WHERE false",
      TRUNCATE: "TRUNCATE auth.account",
    },
  };
  const ALLOWED: Record<string, Record<string, readonly string[]>> = {
    backend: { "app.profile_level": ["SELECT", "INSERT", "UPDATE", "DELETE"], "app.member": ["SELECT"] },
    backend_auth: { "auth.account": ["SELECT", "INSERT", "UPDATE", "DELETE"] },
    indexer: {},
    door: {},
  };

  test.each(["backend", "backend_auth", "indexer", "door"] as const)("%s", async (role) => {
    const as = await postgres.connectAs(database, role, 1);
    for (const [table, statements] of Object.entries(STATEMENTS)) {
      const ran: string[] = [];
      for (const verb of VERBS) {
        const statement = statements[verb];
        // A view cannot be truncated.
        if (statement === undefined) continue;
        const code = await as.unsafe(statement).then(
          () => null,
          (error: unknown) => (error as { errno?: string }).errno,
        );
        if (code === null) ran.push(verb);
        else expect({ table, verb, code }).toEqual({ table, verb, code: "42501" });
      }
      expect({ role, table, ran }).toEqual({ role, table, ran: [...(ALLOWED[role]?.[table] ?? [])] });
    }
  });

  test("backend cannot move a level to another member", async () => {
    const moved = pool`UPDATE app.profile_level SET did = 'did:plc:x' WHERE false`.then(
      () => null,
      (error: unknown) => (error as { errno?: string }).errno,
    );
    expect(await moved).toBe("42501");
  });
});
