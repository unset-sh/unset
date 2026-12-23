// unset's grants on communities against real Postgres, connected as `backend`: one per group and member, sealed to
// their row, and never read across members.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createGroupGrantRevocation } from "../atproto/group-host/revoke.ts";
import type { SavedSession } from "../atproto/oauth/oauth-client.ts";
import { createSealer, parseKeyring } from "@unset-sh/seal";
import { createGroupGrantStores } from "./group-grants.ts";
import { createMemberRows } from "./member-rows.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createSealer(keyring);
const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };

const GROUP = "did:plc:gggggggggggggggggggggggg";
const ALICE = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
type Saved = { authMethod: { method: "private_key_jwt"; kid: string }; tokenSet: { access: string } };

describe("group grants", () => {
  test("each member's grant on a group is their own, sealed, and replaced in place", async () => {
    const grants = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    const grant = (access: string): Saved => ({
      authMethod: { method: "private_key_jwt", kid: "A" },
      tokenSet: { access },
    });
    await grants.forMember(ALICE).set(GROUP, grant("alice-secret-token"));
    const renewing = grants.forMember(ALICE);
    await renewing.get(GROUP);
    await renewing.set(GROUP, grant("alice-refreshed"));

    expect(await grants.forMember(ALICE).get(GROUP)).toEqual(grant("alice-refreshed"));
    expect(await grants.forMember(BOB).get(GROUP)).toBeUndefined();
    expect(await grants.holdersOf(GROUP, 9)).toEqual([ALICE]);
    expect(await postgres.sql(database, "SELECT sealed FROM app.group_grant")).not.toContain("alice-refreshed");

    await grants.forMember(ALICE).del(GROUP);
    expect(await grants.holdersOf(GROUP, 9)).toEqual([]);
  });

  test("an erasure ends the grants it found, and neither one renewed since nor any once another erasure is on record", async () => {
    const grants = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    const grant = (access: string): Saved => ({
      authMethod: { method: "private_key_jwt", kid: "A" },
      tokenSet: { access },
    });
    const [renewed, kept] = [GROUP, "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh"];
    await grants.forMember(ALICE).set(renewed, grant("old"));
    await grants.forMember(ALICE).set(kept, grant("same"));
    await expect(grants.toEnd(ALICE, "2026-12-22 12:00:00+00")).rejects.toThrow("not on record");
    const erasure = await postgres.sql(
      database,
      `INSERT INTO app.erasure_pending (did, next_at) VALUES ('${ALICE}', now()) RETURNING since::text`,
    );
    const { groups, store } = await grants.toEnd(ALICE, erasure);
    expect(groups.toSorted()).toEqual([renewed, kept].toSorted());
    // Another copy's renewal, before the revocation reads the grant.
    const renewing = grants.forMember(ALICE);
    await renewing.get(renewed);
    await renewing.set(renewed, grant("new"));

    await expect(store.get(renewed)).rejects.toMatchObject({ code: "store.superseded" });
    await store.del(renewed);
    expect(await store.get(kept)).toEqual(grant("same"));
    await store.del(kept);
    expect(await grants.forMember(ALICE).get(renewed)).toEqual(grant("new"));
    expect(await grants.holdersOf(kept, 9)).toEqual([]);
    await postgres.sql(database, "UPDATE app.erasure_pending SET since = since + interval '1 microsecond'");
    await expect(grants.toEnd(ALICE, erasure)).rejects.toThrow("not on record");
  });

  test("a grant renewed between its revocation and the rows' clean-up is kept, and the next try revokes it", async () => {
    const grants = createGroupGrantStores<SavedSession>({ pool: backend, sealer, log });
    const grant = (access: string) =>
      ({ authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { access } }) as unknown as SavedSession;
    await grants.forMember(ALICE).set(GROUP, grant("old"));
    const erasure = await postgres.sql(
      database,
      `INSERT INTO app.erasure_pending (did, next_at) VALUES ('${ALICE}', now()) RETURNING since::text`,
    );
    // Another copy read the grant before the erasure, and stores what it renewed right after the revocation read it.
    const renewing = grants.forMember(ALICE);
    await renewing.get(GROUP);
    const revoked: unknown[] = [];
    const endGrants = createGroupGrantRevocation({
      grants,
      clientFor: (store) => ({
        revoke: async (group) => {
          revoked.push(await store.get(group));
          if (revoked.length === 1) await renewing.set(GROUP, grant("new"));
          await store.del(group);
        },
      }),
    });
    const member = { userId: crypto.randomUUID(), did: ALICE as Did, sessionIds: [], erasure };
    const erase = async () => {
      await endGrants(member.did, erasure, new AbortController().signal);
      await createMemberRows(backend).forget(member);
    };
    await expect(erase()).rejects.toThrow("community grant");
    expect(await grants.forMember(ALICE).get(GROUP)).toEqual(grant("new"));
    expect(await postgres.sql(database, "SELECT count(*) FROM app.erased_member")).toBe("0");
    await erase();
    expect(revoked).toEqual([grant("old"), grant("new")]);
    expect(await grants.holdersOf(GROUP, 9)).toEqual([]);
    expect(await postgres.sql(database, "SELECT did FROM app.erased_member")).toBe(ALICE);
  });

  test("a community founded while its founder's account is being deleted leaves no grant behind", async () => {
    const grants = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    const grant: Saved = { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { access: "a" } };
    await postgres.sql(
      database,
      `INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${ALICE}', now() + interval '15 minutes', 'deletion')`,
    );
    await expect(grants.forMember(ALICE).set(GROUP, grant)).rejects.toMatchObject({ code: "store.superseded" });
    await grants.forMember(BOB).set(GROUP, grant);
    expect(await grants.holdersOf(GROUP, 10)).toEqual([BOB]);
  });

  test("a founding's grant is saved although Postgres refuses the first tries", async () => {
    const refusedUntil = performance.now() + 1_500;
    const failing = <T>(send: () => T) =>
      performance.now() < refusedUntil ? Promise.reject(new Error("connection closed")) : send();
    const flaky = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]) => failing(() => backend(strings, ...values)),
      {
        unsafe: (text: string, params: unknown[]) => failing(() => backend.unsafe(text, params)),
        options: backend.options,
      },
    ) as unknown as Pool;
    const grant: Saved = { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { access: "a" } };
    await createGroupGrantStores<Saved>({ pool: flaky, sealer, log }).forMember(ALICE).set(GROUP, grant);
    const other = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    expect(await other.forMember(ALICE).get(GROUP)).toEqual(grant);
  });

  test("a founding tried again after its answer was lost leaves the grant renewed since", async () => {
    const saved = (access: string): Saved => ({
      authMethod: { method: "private_key_jwt", kid: "A" },
      tokenSet: { access },
    });
    const others = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    let tries = 0;
    const answerLost = async (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => {
      const stored: unknown = await backend(strings, ...values);
      if (++tries > 1) return stored;
      const renewing = others.forMember(ALICE);
      await renewing.get(GROUP);
      await renewing.set(GROUP, saved("renewed"));
      throw new Error("connection closed");
    };
    const pool = Object.assign(answerLost, {
      unsafe: (text: string, params: unknown[]) => backend.unsafe(text, params),
      options: backend.options,
    }) as unknown as Pool;
    const founding = createGroupGrantStores<Saved>({ pool, sealer, log }).forMember(ALICE).set(GROUP, saved("first"));
    await expect(founding).rejects.toMatchObject({ code: "store.superseded" });
    expect(tries).toBe(2);
    expect(await others.forMember(ALICE).get(GROUP)).toEqual(saved("renewed"));
  });

  test("a sealed grant moved to another member's row does not open", async () => {
    const grants = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    await grants
      .forMember(ALICE)
      .set(GROUP, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { access: "a" } });
    await postgres.sql(
      database,
      `INSERT INTO app.group_grant (key, group_did, member_did, sealed, client_kid, updated_at)
       SELECT group_did || ' ${BOB}', group_did, '${BOB}', sealed, client_kid, now() FROM app.group_grant WHERE member_did = '${ALICE}'`,
    );
    expect(await grants.forMember(BOB).get(GROUP)).toBeUndefined();
  });
  test("lists each group once, newest first grant first, up to the limit", async () => {
    const grants = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    const OLD = "did:plc:oooooooooooooooooooooooo";
    const NEW = "did:plc:nnnnnnnnnnnnnnnnnnnnnnnn";
    await postgres.sql(
      database,
      `DELETE FROM app.group_grant;
       INSERT INTO app.group_grant (key, group_did, member_did, sealed, client_kid, updated_at) VALUES
         ('${OLD} ${ALICE}', '${OLD}', '${ALICE}', 's1.k1.x', 'A', now() - interval '3 days'),
         ('${OLD} ${BOB}', '${OLD}', '${BOB}', 's1.k1.x', 'A', now()),
         ('${NEW} ${ALICE}', '${NEW}', '${ALICE}', 's1.k1.x', 'A', now() - interval '1 day')`,
    );
    expect(await grants.newest(10)).toEqual([NEW, OLD]);
    expect(await grants.newest(1)).toEqual([NEW]);
  });

  test("lists the members holding a grant on one group by DID, a page at a time", async () => {
    const grants = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    const OTHER = "did:plc:oooooooooooooooooooooooo";
    await postgres.sql(
      database,
      `DELETE FROM app.group_grant;
       INSERT INTO app.group_grant (key, group_did, member_did, sealed, client_kid, updated_at) VALUES
         ('${GROUP} ${BOB}', '${GROUP}', '${BOB}', 's1.k1.x', 'A', now()),
         ('${GROUP} ${ALICE}', '${GROUP}', '${ALICE}', 's1.k1.x', 'A', now() - interval '1 day'),
         ('${OTHER} ${ALICE}', '${OTHER}', '${ALICE}', 's1.k1.x', 'A', now())`,
    );
    expect(await grants.holdersOf(GROUP, 10)).toEqual([ALICE, BOB].sort());
    const [first] = await grants.holdersOf(GROUP, 1);
    expect(first).toBe([ALICE, BOB].sort()[0]);
    expect(await grants.holdersOf(GROUP, 10, first)).toEqual([ALICE, BOB].sort().slice(1));
    expect(await grants.holdersOf("did:plc:zzzzzzzzzzzzzzzzzzzzzzzz", 10)).toEqual([]);
  });
});
