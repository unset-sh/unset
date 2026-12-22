// What the Postgres decision does beside a change, during an erasure and when the database is slow, as the API's own
// role. The rules themselves are in domains/authz/test-permission-cases.ts, which
// libs/openfga/permissions.integration.test.ts runs on it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Authorizer, ownProfile, principalOf } from "../../domains/authz/index.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import { startTestMembers } from "../auth/test-members.ts";
import { createPostgresAuthorizer, createProfileLevels } from "./authorizer.ts";
import { createErasedMembers } from "./erased-members.ts";
import { createMemberRows } from "./member-rows.ts";
import { createPluginInstallations } from "./plugin-installations.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let pool: Pool;
let authorizer: Authorizer;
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
let made = 0;
const newDid = () => parseDid(`did:plc:${"abcdefghijklmnopqrstuvwxyz"[made++] ?? ""}${"a".repeat(23)}`) as Did;
/** A member who signed in and whose page is recorded at `level`. */
async function member(level?: "public" | "signed-in" | "owner-only"): Promise<Did> {
  const did = newDid();
  await members.signIn(did);
  if (level !== undefined) await levels.recordProfileVisibility(did, level);
  return did;
}
const read = (did: Did) => authorizer.may(VISITOR, "read", ownProfile(did));

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  members = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  pool = await postgres.connectAs(database, "backend", 8);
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
        (tx) => createProfileLevels(tx).recordProfileVisibility(did, "owner-only"),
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
      (tx: Pool) => createPluginInstallations(tx).save(did, "one", { ...granted, operations: [] }),
      (tx: Pool) => createPluginInstallations(tx).save(did, "one", { ...granted, enabled: false }),
      (tx: Pool) => createPluginInstallations(tx).remove(did, "one"),
    ]) {
      await store.save(did, "one", granted);
      expect(await around(change, decide)).toEqual(["allow", "deny"]);
    }
  });

  test("an erasure holds from its commit on, for the owner too", async () => {
    const did = await member("public");
    const decide = async () =>
      `${await read(did)} ${await authorizer.may(principalOf({ did }), "export", { kind: "account", id: did })}`;
    expect(await around((tx) => tx`INSERT INTO app.erased_member (did) VALUES (${did})`, decide)).toEqual([
      "allow allow",
      "deny deny",
    ]);
  });

  test("under load, no decision begun after a narrowing allows, and each begun during it is a plain answer", async () => {
    const did = await member("public");
    let narrowed = false;
    const answers: { after: boolean; answer: string }[] = [];
    const reader = async () => {
      for (let i = 0; i < 60; i += 1) {
        const after = narrowed;
        answers.push({ after, answer: await read(did) });
      }
    };
    await Promise.all([
      ...Array.from({ length: 5 }, reader),
      (async () => {
        await Bun.sleep(10);
        await levels.recordProfileVisibility(did, "owner-only");
        narrowed = true;
      })(),
    ]);
    const after = answers.filter((each) => each.after).map((each) => each.answer);
    expect(after.length).toBeGreaterThan(0);
    expect(new Set(after)).toEqual(new Set(["deny"]));
    expect(answers.map((each) => each.answer)).not.toContain("unavailable");
  });
});

describe("a member being erased", () => {
  const forget = (did: Did) => createMemberRows(pool).forget({ did, userId: crypto.randomUUID(), sessionIds: [] });

  test("their page and account are closed as soon as their rows go, while the account itself is still there", async () => {
    const did = await member("public");
    await forget(did);
    expect(await admin(`SELECT count(*) FROM app.member WHERE did = '${did}'`)).toBe("1");
    expect(await read(did)).toBe("deny");
    expect(await authorizer.may(principalOf({ did }), "update", ownProfile(did))).toBe("deny");
  });

  test("a level recorded after it is not kept; one that slipped in beside it never opens the page, even once they return", async () => {
    const did = await member("public");
    await forget(did);
    await levels.recordProfileVisibility(did, "public");
    expect(await admin(`SELECT count(*) FROM app.profile_level WHERE did = '${did}'`)).toBe("0");
    await admin(`INSERT INTO app.profile_level (did, visibility) VALUES ('${did}', 'public')`);
    expect(await read(did)).toBe("deny");
    const lock = { pool: await postgres.connectAs(database, "backend"), log };
    const erased = createErasedMembers(pool, lock, (_did, work) => work(new AbortController().signal));
    await erased.returned(did, true);
    expect(await read(did)).toBe("deny");
    expect(await authorizer.may(principalOf({ did }), "update", ownProfile(did))).toBe("allow");
    // An ordinary sign-in, with no erasure behind it, keeps the level.
    await levels.recordProfileVisibility(did, "public");
    await erased.returned(did, false);
    expect(await read(did)).toBe("allow");
  });

  test("an account that is gone closes the page, with or without a record of the erasure", async () => {
    const did = await member("public");
    await admin(`DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${did}')`);
    expect(await read(did)).toBe("deny");
  });
});

describe("no answer from the database", () => {
  test("a read held up past the deadline is unavailable, says nothing of whom, and leaves the pool usable", async () => {
    const did = await member("public");
    const hurried = createPostgresAuthorizer({ pool, log, timeoutMs: 100 });
    lines.length = 0;
    const blocked = admin(`BEGIN; LOCK TABLE app.profile_level IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(0.6); COMMIT`);
    await Bun.sleep(150);
    const started = performance.now();
    expect(await hurried.may(VISITOR, "read", ownProfile(did))).toBe("unavailable");
    expect(performance.now() - started).toBeLessThan(400);
    await blocked;
    expect(lines.join()).not.toContain("did:");
    expect(lines).toHaveLength(1);
    expect(await hurried.may(VISITOR, "read", ownProfile(did))).toBe("allow");
  });

  test("an id that names no member is denied without asking", async () => {
    const closed = createPostgresAuthorizer({ pool: {} as Pool, log });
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
      INSERT: "INSERT INTO app.profile_level (did, visibility) SELECT 'did:plc:x', 'public' WHERE false",
      UPDATE: "UPDATE app.profile_level SET visibility = 'public' WHERE did = 'none'",
      DELETE: "DELETE FROM app.profile_level WHERE did = 'none'",
      TRUNCATE: "TRUNCATE app.profile_level",
    },
    "app.member": {
      SELECT: "SELECT did FROM app.member WHERE false",
      INSERT: "INSERT INTO app.member (did) SELECT 'did:plc:x' WHERE false",
      UPDATE: "UPDATE app.member SET did = 'x' WHERE did = 'none'",
      DELETE: "DELETE FROM app.member WHERE did = 'none'",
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
