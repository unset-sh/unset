// Setting up a profile, through the routes web calls, against real Postgres and a PDS in memory: what a sign-in alone
// does and does not do, what each step leaves behind, and where someone goes on after a stop.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type PdsMember, startTestPds, type TestPds } from "../libs/atproto/test-pds.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { type SetupApp, startSetupApp } from "./test-setup-app.ts";

const PROFILE = "sh.unset.actor.profile";
const PAGE = "sh.unset.actor.page";
const DECLARATION = "sh.unset.graph.declaration";
const INBOX = "sh.unset.space.inbox";

let postgres: TestPostgres;
let database: string;
let pds: TestPds;
let member: PdsMember;
let app: SetupApp;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => {
  await postgres.empty(database);
  pds = await startTestPds();
  member = await pds.newMember();
  app = await startSetupApp(postgres, database, pds, [member]);
});
afterEach(async () => {
  await app.close();
  await pds.stop();
});

/** Signed in and agreed, with nothing saved yet. */
const agreed = async () => {
  await app.signIn(member.did);
  await app.agree(member.did);
};
const profile = async () => {
  const { status, body } = await app.send(member.did, "GET", "/me/profile");
  return status === 200 ? body : `${status} ${String(body.code)}`;
};
const saveName = async (displayName: string) => {
  const opened = await profile();
  const cid = typeof opened === "string" ? "" : opened.cid;
  const { status, body } = await app.send(member.did, "PATCH", "/me/profile", { displayName, cid });
  return status === 200 ? "saved" : `${status} ${String(body.code)}`;
};

const xrpc = (method: string, init?: RequestInit) =>
  loopbackFetch(`${pds.url}/xrpc/${method}`, {
    ...init,
    headers: { authorization: member.bearer, "content-type": "application/json" },
  });
/** Puts a record in the member's public repo as another app would. */
const put = async (collection: string, record: object) => {
  const body = JSON.stringify({ repo: member.did, collection, rkey: "self", record: { $type: collection, ...record } });
  expect((await xrpc("com.atproto.repo.putRecord", { method: "POST", body })).status).toBe(200);
};
/** The record in the member's public repo, or null. */
const stored = async (collection: string) => {
  const answer = await xrpc(`com.atproto.repo.getRecord?repo=${member.did}&collection=${collection}&rkey=self`);
  return answer.ok ? ((await answer.json()) as { value: Record<string, unknown> }).value : null;
};
const spaces = async (type: string) => {
  const answer = await xrpc(`com.atproto.space.listSpaces?spaceType=${type}&spaceDid=${member.did}`);
  return ((await answer.json()) as { spaces: unknown[] }).spaces.length;
};
/** What someone signed out is shown of the member's page. */
const shown = async () => {
  const { status, body } = await app.send(null, "GET", `/users/${member.did}/profile`);
  if (status !== 200) return status;
  return body.restricted === true ? "restricted" : "open";
};

describe("someone back from a deletion, whose records are still on their PDS", () => {
  test("stays closed to others when they sign in, until they agree to the terms", async () => {
    await put(PROFILE, { displayName: "Before" });
    await put(PAGE, { createdAt: "2026-12-01T12:00:00.000Z", visibility: "public" });
    await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${member.did}')`);
    expect(await shown()).toBe(404);
    await app.signIn(member.did);
    expect(await shown()).toBe("restricted");
    await app.agree(member.did);
    expect(await shown()).toBe("open");
  });
});

describe("a sign-in alone", () => {
  test("writes nothing to the member's PDS before they agree to the terms", async () => {
    await app.signIn(member.did);
    expect({ declaration: await stored(DECLARATION), inboxes: await spaces(INBOX) }).toEqual({
      declaration: null,
      inboxes: 0,
    });
    await app.agree(member.did);
    expect(await stored(DECLARATION)).not.toBeNull();
    expect(await spaces(INBOX)).toBe(1);
  });

  test("never makes a profile or a page, before the terms or after", async () => {
    await app.signIn(member.did);
    await app.agree(member.did);
    await app.signIn(member.did);
    expect([await stored(PROFILE), await stored(PAGE)]).toEqual([null, null]);
  });
});

describe("the member's own profile", () => {
  test("that is missing is read as none, one that is invalid as there but without a name, one unread as neither", async () => {
    await agreed();
    expect(await profile()).toEqual({ did: member.did, cid: "" });
    await put(PROFILE, { displayName: 7, description: "Kept", other: true });
    expect(await profile()).toEqual({ did: member.did, cid: expect.stringMatching(/^bafyrei/), description: "Kept" });
    pds.refuse("com.atproto.repo.getRecord", "InternalServerError", 500);
    expect(await profile()).toBe("503 pds_unreachable");
  });

  test("that is invalid is repaired by a new name, and keeps what else it holds", async () => {
    await agreed();
    await put(PROFILE, { displayName: 7, description: "Kept", other: true });
    expect(await saveName("River")).toBe("saved");
    expect(await stored(PROFILE)).toMatchObject({ displayName: "River", description: "Kept", other: true });
  });

  test("that cannot be read is not written over", async () => {
    await agreed();
    await put(PROFILE, { displayName: "Before" });
    pds.refuse("com.atproto.repo.getRecord", "InternalServerError", 500);
    expect(await saveName("River")).toBe("503 pds_unreachable");
    pds.allow("com.atproto.repo.getRecord");
    expect(await stored(PROFILE)).toMatchObject({ displayName: "Before" });
  });
});

describe("an inbox left half made", () => {
  test("is finished by the next sign-in, with one space", async () => {
    pds.refuse("com.atproto.repo.putRecord", "InternalServerError", 500);
    await agreed();
    pds.allow("com.atproto.repo.putRecord");
    expect({ declaration: await stored(DECLARATION), inboxes: await spaces(INBOX) }).toEqual({
      declaration: null,
      inboxes: 1,
    });
    await app.signIn(member.did);
    expect(await stored(DECLARATION)).toMatchObject({ inbox: `at:space/${member.did}/${INBOX}/self` });
    expect(await spaces(INBOX)).toBe(1);
  });
});

describe("a first profile", () => {
  const ways = [
    ["on a server without spaces", "MethodNotImplemented", 501],
    // @atproto/pds before 0.6.0 (0.5.70 pipethrough.ts) passes a method it does not know on: with nowhere to pass it
    // to it answers this, and otherwise the 403 of the row after.
    ["on a server that does not know spaces", "InvalidRequest", 400],
    ["with a sign-in that lacks the permission", "ScopeMissingError", 403],
    ["while the server is down", "InternalServerError", 503],
  ] as const;
  for (const step of ["listSpaces", "createSpace"]) {
    test.each(ways)(`%s is not published until the private space is there (${step})`, async (_way, error, status) => {
      await agreed();
      pds.refuse(`com.atproto.space.${step}`, error, status);
      const refused = await saveName("River");
      pds.allow(`com.atproto.space.${step}`);
      expect({ saved: refused === "saved", stored: await stored(PROFILE) }).toEqual({ saved: false, stored: null });
      expect(await saveName("River")).toBe("saved");
      expect(await spaces("sh.unset.space.private")).toBe(1);
    });
  }

  test("is not asked for a space again once it is there", async () => {
    await put(PROFILE, { displayName: "Before" });
    await agreed();
    pds.refuse("com.atproto.space.listSpaces", "MethodNotImplemented", 501);
    expect(await saveName("River")).toBe("saved");
  });
});

test("after a move to another PDS the profile stays, and the inbox is made there once", async () => {
  await agreed();
  await saveName("River");
  const kept = await stored(PROFILE);
  await app.close();
  await pds.stop();
  pds = await startTestPds();
  app = await startSetupApp(postgres, database, pds, [member]);
  // The repo moves with the account; its spaces do not.
  await put(PROFILE, kept ?? {});
  await app.signIn(member.did);
  await app.signIn(member.did);
  expect(await profile()).toMatchObject({ displayName: "River" });
  expect(await stored(DECLARATION)).not.toBeNull();
  expect(await spaces(INBOX)).toBe(1);
});
