// unset's grants on communities against real Postgres, connected as `backend`: one per group and member, sealed to
// their row, and never read across members.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Logger } from "../../shared/log/index.ts";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import { createGroupGrantStores } from "./group-grants.ts";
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
const sealer = createJweSealer(keyring);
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
    expect(await postgres.sql(database, "SELECT sealed, jwe FROM app.group_grant")).not.toContain("alice-refreshed");

    await grants.forMember(ALICE).del(GROUP);
    expect(await grants.holdersOf(GROUP, 9)).toEqual([]);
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
    const answerLost = async (text: string, params: unknown[]): Promise<unknown> => {
      const stored: unknown = await backend.unsafe(text, params);
      if (++tries > 1) return stored;
      const renewing = others.forMember(ALICE);
      await renewing.get(GROUP);
      await renewing.set(GROUP, saved("renewed"));
      throw new Error("connection closed");
    };
    const pool = { unsafe: answerLost, options: backend.options } as unknown as Pool;
    const founding = createGroupGrantStores<Saved>({ pool, sealer, log }).forMember(ALICE).set(GROUP, saved("first"));
    await expect(founding).rejects.toMatchObject({ code: "store.superseded" });
    expect(tries).toBe(2);
    expect(await others.forMember(ALICE).get(GROUP)).toEqual(saved("renewed"));
  });

  test("a sealed grant moved to another member's row does not open, and is kept: a wrong key looks the same", async () => {
    const grants = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    await grants
      .forMember(ALICE)
      .set(GROUP, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { access: "a" } });
    await postgres.sql(
      database,
      `INSERT INTO app.group_grant (key, group_did, member_did, sealed, jwe, client_kid, updated_at)
       SELECT group_did || ' ${BOB}', group_did, '${BOB}', sealed, jwe, client_kid, now() FROM app.group_grant WHERE member_did = '${ALICE}'`,
    );
    const bobs = grants.forMember(BOB);
    await expect(bobs.get(GROUP)).rejects.toThrow("store.unavailable");
    // Nor does a grant given since take its place.
    await expect(
      bobs.set(GROUP, { authMethod: { method: "private_key_jwt", kid: "B" }, tokenSet: { access: "b" } }),
    ).rejects.toThrow("store.superseded");
    const held = `SELECT count(*), count(DISTINCT sealed) FROM app.group_grant`;
    expect(await postgres.sql(database, held)).toBe("2|1");
  });

  test("a grant an earlier release stored is not read, and stays", async () => {
    const grants = createGroupGrantStores<Saved>({ pool: backend, sealer, log });
    await postgres.sql(
      database,
      `INSERT INTO app.group_grant (key, group_did, member_did, sealed, client_kid, updated_at)
         VALUES ('${GROUP} ${ALICE}', '${GROUP}', '${ALICE}', 's1.k1.x', 'A', now())`,
    );
    await expect(grants.forMember(ALICE).get(GROUP)).rejects.toMatchObject({ code: "store.old_format" });
    expect(await grants.holdersOf(GROUP, 9)).toEqual([ALICE]);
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
