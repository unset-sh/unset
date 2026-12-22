// A picture upload from the route to what is kept: real sessions, new-member limits and evidence packages in Postgres,
// the known-abuse screen, the seal, and drafts in Valkey. The moderation check, the image worker and the day's counter
// stand in, each able to fail, so a refusal and the retry after an outage are both shown. Fails, never skips, without
// Postgres and Valkey.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { connect, createServer, type AddressInfo } from "node:net";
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
import { clientOf } from "../../libs/valkey/client.ts";
import { createDraftStore } from "../../libs/valkey/image-drafts.ts";
import { internalApi } from "./internal-api.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const LISTED = "f".repeat(16) + "0".repeat(48);
const UNLISTED = "0".repeat(64);
/** The smallest WebP the metadata check reads: a RIFF header and one lossless chunk. */
const WEBP = new Uint8Array(Buffer.from("RIFF\x12\0\0\0WEBPVP8L\x06\0\0\0pixels", "latin1"));
const CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const { publicKey, privateKey } = generateKeyPairSync("x25519");

const { VALKEY_URL: url, VALKEY_PASSWORD: password } = process.env;
if (!url || !password)
  throw new Error("uploads.integration.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");
const address = new URL(url);
const valkey = clientOf({ url, password, timeoutMs: 10_000 });

/** What the draft store waits for after it counted the day's drafts and before it goes on. */
let counting: () => Promise<void>;
/** Passes everything on to the queue Valkey, and its answer to the day's count only after `counting`. */
const between = createServer((client) => {
  const server = connect(Number(address.port || 6379), address.hostname);
  let last = Promise.resolve();
  let counted = false;
  client.on("data", (bytes: Buffer) => {
    counted ||= bytes.includes("image-drafts-day");
    server.write(bytes);
  });
  server.on("data", (bytes: Buffer) => {
    last = last.then(counted ? counting : undefined).then(() => void client.write(bytes));
    counted = false;
  });
  for (const [one, other] of [
    [client, server],
    [server, client],
  ] as const)
    one.on("error", () => other.destroy()).on("close", () => other.destroy());
});
let queue: ReturnType<typeof clientOf>;
let draftStore: ReturnType<typeof createDraftStore>;

let postgres: TestPostgres;
let database: string;
let backend: Pool;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let token: string;

/** What the stand-ins do for one upload, and what reached them. */
let hash: string;
let check: Awaited<ReturnType<PictureCheck>>;
let converting: () => Promise<void>;
let evidenceDown: boolean;
let flagged: Did[];
let used: number;

const draftKeys = async () => (await valkey.send("KEYS", [`image-draft*:${ME}*`])) as string[];
const drafts = async () => (await draftKeys()).filter((key) => key.startsWith("image-draft:")).length;
const count = async (table: string) => Number(await postgres.sql(database, `SELECT count(*) FROM ${table}`));

function api() {
  const store = createEvidenceStore(backend);
  return internalApi(
    testDeps({
      sessions: {
        current: (headers) => members.sessions.current(headers),
        endOthers: (headers) => members.sessions.endOthers(headers),
      },
      accounts: members.accounts,
      passkeys: { gate: async () => null, takeStepUp: async () => null },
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
      libraryImages: { read: async () => ({ ok: true, bytes: WEBP, pixels: { width: 10, height: 20 } }) },
      images: createImageUploads({
        check: async () => check,
        convert: async () => {
          await converting();
          return { ok: true, image: { webp: WEBP, width: 10, height: 20 }, pdq: { hash, quality: 100 } };
        },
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
        drafts: draftStore,
      }),
    }),
  );
}

async function send(
  path: string,
  type: string,
  body: string | Uint8Array<ArrayBuffer>,
  bearer: string,
): Promise<string> {
  const headers = { "content-type": type, authorization: `Bearer ${bearer}` };
  const response = await api().handle(new Request(`http://backend${path}`, { method: "POST", headers, body }));
  const { code } = (await response.json()) as { code?: string };
  return code === undefined ? String(response.status) : `${response.status} ${code}`;
}

const upload = (bearer = token) => send("/me/images", "application/octet-stream", WEBP, bearer);
/** A draft of a picture already in the member's library. */
const reuse = () =>
  send("/me/images/from-library", "application/json", JSON.stringify({ rkey: "3kaaaaaaaaaaa", cid: CID }), token);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
  await new Promise<void>((ready) => between.listen(0, "127.0.0.1", ready));
  const { port } = between.address() as AddressInfo;
  queue = clientOf({ url: `redis://127.0.0.1:${port}`, password, timeoutMs: 10_000 });
  draftStore = createDraftStore({ cache: valkey, queue });
}, 60_000);
afterAll(async () => {
  queue?.close();
  between.close();
  valkey.close();
  await members?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  await postgres.empty(database);
  token = await members.signIn(ME);
  hash = UNLISTED;
  check = "clear";
  converting = async () => {};
  evidenceDown = false;
  counting = async () => {};
  const kept = await draftKeys();
  if (kept.length > 0) await valkey.send("DEL", kept);
  flagged = [];
  used = 0;
});

describe("a picture on the known-abuse list", () => {
  test("is refused, flagged and sealed as evidence only the offline key opens", async () => {
    hash = LISTED;
    expect(await upload()).toBe("422 refused");
    expect([await drafts(), flagged, await count("evidence.package")]).toEqual([0, [ME], 1]);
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
    expect([await drafts(), flagged, await count("evidence.package")]).toEqual([0, [], 0]);
  });

  test("stays refused and flagged when its evidence cannot be kept", async () => {
    hash = LISTED;
    evidenceDown = true;
    expect(await upload()).toBe("422 refused");
    expect([await drafts(), flagged, await count("evidence.package")]).toEqual([0, [ME], 0]);
  });

  test("keeps its evidence when the member's account is erased", async () => {
    hash = LISTED;
    await upload();
    await createMemberRows(backend).forget({ did: ME, userId: crypto.randomUUID(), sessionIds: [] });
    expect([await count("evidence.package"), await count("app.member_trust")]).toEqual([1, 0]);
  });
});

describe("an upload still running when its session ends", () => {
  /** What the upload answers when `change` is made while the worker has the picture, or once its draft is `counted`. */
  async function during(change: () => Promise<unknown>, starting = upload, counted = false): Promise<string> {
    const [reached, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const held = () => {
      reached.resolve();
      return release.promise;
    };
    if (counted) counting = held;
    else converting = held;
    const running = starting();
    await reached.promise;
    await change().finally(release.resolve);
    return running;
  }
  const asMember = async (method: string, path: string, bearer: string) => {
    const headers = { authorization: `Bearer ${bearer}` };
    expect((await api().handle(new Request(`http://backend${path}`, { method, headers }))).status).toBe(204);
  };

  test("stores no draft once the member signed out everywhere else, and the browser that did it goes on", async () => {
    const phone = await members.signIn(ME);
    expect(await during(() => asMember("DELETE", "/me/sessions", phone))).toBe("401 no_session");
    expect(await drafts()).toBe(0);
    expect(await upload(phone)).toBe("201");
  });

  test("stores no draft once the account is deleted", async () => {
    expect(await during(() => asMember("DELETE", "/me/account", token))).toBe("401 no_session");
    expect(await drafts()).toBe(0);
  });

  test("stores no draft when that happens between the day's count and the draft", async () => {
    const phone = await members.signIn(ME);
    expect(await during(() => asMember("DELETE", "/me/sessions", phone), upload, true)).toBe("401 no_session");
    const keys = await draftKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toStartWith(`image-drafts-day:${ME}:`);
  });

  test("stores no draft of a library picture either", async () => {
    expect(await during(async () => {}, reuse)).toBe("201");
    expect(await during(() => asMember("DELETE", "/me/account", token), reuse)).toBe("401 no_session");
    expect(await drafts()).toBe(1);
  });

  test("is refused when the session can no longer be read, and the member may try again", async () => {
    const renamed = (from: string, to: string) =>
      postgres.sql(database, `ALTER TABLE auth."${from}" RENAME TO "${to}"`);
    try {
      expect(await during(() => renamed("session", "session_away"))).toBe("503 unavailable");
    } finally {
      await renamed("session_away", "session");
    }
    expect([used, await drafts()]).toEqual([0, 0]);
    expect(await upload()).toBe("201");
  });

  test("is still flagged and kept as evidence when the picture is on the known-abuse list", async () => {
    hash = LISTED;
    expect(await during(() => asMember("DELETE", "/me/account", token))).toBe("422 refused");
    expect([await drafts(), flagged, await count("evidence.package")]).toEqual([0, [ME], 1]);
  });
});

describe("an upload that is turned away", () => {
  test("without a session, or once the session ends, nothing is looked at", async () => {
    await postgres.sql(database, `DELETE FROM app.oauth_session WHERE did = '${ME}'`);
    expect(await upload()).toBe("401 no_session");
    expect(await upload("nobody")).toBe("401 no_session");
    expect([used, await drafts()]).toEqual([0, 0]);
  });

  test("while the check cannot answer costs nothing, and the same picture is taken once it can", async () => {
    check = "unavailable";
    expect(await upload()).toBe("503 unavailable");
    expect([used, await drafts()]).toEqual([0, 0]);
    check = "clear";
    expect(await upload()).toBe("201");
    expect([used, await drafts()]).toEqual([1, 1]);
  });

  test("past a new member's day is refused, reported members too, until the limits lift", async () => {
    used = DAILY_LIMITS.upload;
    expect(await upload()).toBe("429 new_member_limit");
    await postgres.sql(database, `UPDATE app.member_trust SET state = 'held' WHERE did = '${ME}'`);
    expect(await upload()).toBe("429 new_member_limit");
    expect(await drafts()).toBe(0);
    await postgres.sql(database, `UPDATE app.member_trust SET state = 'lifted' WHERE did = '${ME}'`);
    expect(await upload()).toBe("201");
  });
});
