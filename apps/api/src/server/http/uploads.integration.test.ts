// A picture upload from the route to what is kept: real sessions, new-member limits and evidence packages in Postgres,
// the known-abuse screen and the seal. The moderation check, the image worker, the drafts and the day's counter stand
// in, each able to fail, so a refusal and the retry after an outage are both shown. Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { openSealed, sealTo } from "@unset-sh/seal";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { createEvidenceKeeper } from "../../domains/image/evidence.ts";
import { createPictureScreen, parseHeldList } from "../../domains/image/safety.ts";
import { createImageUploads, type PictureCheck } from "../../domains/image/upload.ts";
import { createTrust, DAILY_LIMITS } from "../../domains/trust/trust.ts";
import { startTestMembers } from "../../libs/auth/test-members.ts";
import { createEvidenceStore } from "../../libs/postgres/evidence-store.ts";
import { createMemberRows } from "../../libs/postgres/member-rows.ts";
import type { Pool } from "../../libs/postgres/pool.ts";
import { sealedContext } from "../../libs/postgres/sealed-columns.ts";
import { startTestPostgres, type TestPostgres } from "../../libs/postgres/test-database.ts";
import { createTrustStore } from "../../libs/postgres/trust-store.ts";
import { internalApi } from "./internal-api.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const LISTED = "f".repeat(16) + "0".repeat(48);
const UNLISTED = "0".repeat(64);
/** The smallest WebP the metadata check reads: a RIFF header and one lossless chunk. */
const WEBP = new Uint8Array(Buffer.from("RIFF\x12\0\0\0WEBPVP8L\x06\0\0\0pixels", "latin1"));
const { publicKey, privateKey } = generateKeyPairSync("x25519");

let postgres: TestPostgres;
let database: string;
let backend: Pool;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let token: string;

/** What the stand-ins do for one upload, and what reached them. */
let hash: string;
let check: Awaited<ReturnType<PictureCheck>>;
let evidenceDown: boolean;
let drafts: number;
let flagged: Did[];
let used: number;

const count = async (table: string) => Number(await postgres.sql(database, `SELECT count(*) FROM ${table}`));

async function upload(bearer: string | undefined = token): Promise<string> {
  const store = createEvidenceStore(backend);
  const app = internalApi(
    testDeps({
      sessions: { current: (headers) => members.sessions.current(headers) },
      authorizer: { may: async () => "allow" },
      trust: createTrust({
        store: createTrustStore(backend),
        joinedAt: async () => new Date(),
        counter: {
          spend: async (_did, _action, limit) => used < limit && ++used > 0,
          refund: async () => void (used -= 1),
          used: async () => used,
        },
        signals: {
          strongSignIn: async () => false,
          networkHistory: async () => null,
          filledPage: async () => false,
          friends: async () => [],
        },
        now: () => new Date(),
      }),
      images: createImageUploads({
        check: async () => check,
        convert: async () => ({
          ok: true,
          image: { webp: WEBP, width: 10, height: 20 },
          pdq: { hash, quality: 100 },
        }),
        screen: createPictureScreen({
          list: parseHeldList(`${LISTED} test-list`),
          keep: createEvidenceKeeper({
            seal: (id, bytes) => sealTo(publicKey, bytes, sealedContext("evidence.package.sealed", id)),
            store: (evidence) => (evidenceDown ? Promise.reject(new Error("down")) : store.keep(evidence)),
          }),
          flag: async (did) => {
            flagged.push(did);
            return "filed";
          },
        }),
        drafts: {
          put: async () => {
            drafts += 1;
            return { ok: true, id: "11111111-1111-4111-8111-111111111111" };
          },
          take: async () => undefined,
        },
      }),
    }),
  );
  const response = await app.handle(
    new Request("http://backend/me/images", {
      method: "POST",
      headers: { "content-type": "application/octet-stream", authorization: `Bearer ${bearer}` },
      body: WEBP,
    }),
  );
  const { code } = (await response.json()) as { code?: string };
  return code === undefined ? String(response.status) : `${response.status} ${code}`;
}

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
}, 60_000);
afterAll(async () => {
  await members?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  await postgres.empty(database);
  token = await members.signIn(ME);
  hash = UNLISTED;
  check = "clear";
  evidenceDown = false;
  drafts = 0;
  flagged = [];
  used = 0;
});

describe("a picture on the known-abuse list", () => {
  test("is refused, flagged and sealed as evidence only the offline key opens", async () => {
    hash = LISTED;
    expect(await upload()).toBe("422 refused");
    expect([drafts, flagged, await count("evidence.package")]).toEqual([0, [ME], 1]);
    const manifest = await postgres.sql(database, "SELECT manifest::text FROM evidence.package");
    expect(manifest).not.toContain(ME);
    const [id = "", sealed = ""] = (
      await postgres.sql(database, "SELECT id || ' ' || sealed FROM evidence.package")
    ).split(" ");
    const opened = new TextDecoder().decode(
      openSealed(privateKey, sealed.trim(), sealedContext("evidence.package.sealed", id)),
    );
    expect(opened).toContain(ME);
  });

  test("answers what any refused picture answers, and leaves a picture the check refused without evidence", async () => {
    check = "refused";
    expect(await upload()).toBe("422 refused");
    expect([drafts, flagged, await count("evidence.package")]).toEqual([0, [], 0]);
  });

  test("stays refused and flagged when its evidence cannot be kept", async () => {
    hash = LISTED;
    evidenceDown = true;
    expect(await upload()).toBe("422 refused");
    expect([drafts, flagged, await count("evidence.package")]).toEqual([0, [ME], 0]);
  });

  test("keeps its evidence when the member's account is erased", async () => {
    hash = LISTED;
    await upload();
    await createMemberRows(backend).forget({ did: ME, userId: crypto.randomUUID(), sessionIds: [] });
    expect([await count("evidence.package"), await count("app.member_trust")]).toEqual([1, 0]);
  });
});

describe("an upload that is turned away", () => {
  test("without a session, or once the session ends, nothing is looked at", async () => {
    await postgres.sql(database, `DELETE FROM app.oauth_session WHERE did = '${ME}'`);
    expect(await upload()).toBe("401 no_session");
    expect(await upload("nobody")).toBe("401 no_session");
    expect([used, drafts]).toEqual([0, 0]);
  });

  test("while the check cannot answer costs nothing, and the same picture is taken once it can", async () => {
    check = "unavailable";
    expect(await upload()).toBe("503 unavailable");
    expect([used, drafts]).toEqual([0, 0]);
    check = "clear";
    expect(await upload()).toBe("201");
    expect([used, drafts]).toEqual([1, 1]);
  });

  test("past a new member's day is refused, reported members too, until the limits lift", async () => {
    used = DAILY_LIMITS.upload;
    expect(await upload()).toBe("429 new_member_limit");
    await postgres.sql(database, `UPDATE app.member_trust SET state = 'held' WHERE did = '${ME}'`);
    expect(await upload()).toBe("429 new_member_limit");
    expect(drafts).toBe(0);
    await postgres.sql(database, `UPDATE app.member_trust SET state = 'lifted' WHERE did = '${ME}'`);
    expect(await upload()).toBe("201");
  });
});
