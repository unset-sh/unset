// The door's public listener against in-memory ports: what each refusal is, which cookie a redeem reads and sets, and
// the page's CSP. test/store.integration.test.ts runs the same flows against Postgres.
import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { signEnvelope } from "@unset-sh/chat-envelope";
import { problem } from "@unset-sh/server-kit";
import { createCountDoor } from "./count.ts";
import type { BrowserRow, Browsers, ChatServer } from "./domain/browser.ts";
import type { Passkeys, StoredPasskey } from "./domain/passkey.ts";
import { signInChallenge } from "./domain/passkey.ts";
import type { PushKeys } from "./domain/push.ts";
import { softPasskey } from "../test/authenticator.ts";
import type { SetupClaims } from "./domain/setup.ts";
import { pageCsp } from "./page.ts";
import { BROWSER_COOKIE, createDoor, createLogger, type Lookups, STATE_COOKIE } from "./routes.ts";

const ORIGIN = "https://unset.cc";
const WEB = "https://unset.sh";
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const FOLLOWS_NOT = "did:plc:cccccccccccccccccccccccc";
const LOCAL = "a".repeat(24);
const STATE = "S".repeat(43);
const SESSION_REF = "R".repeat(43);
const NOW = Date.parse("2026-12-02T12:00:00Z");

const api = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const silent = createLogger({ service: "chat-door", commit: "0".repeat(40), env: "test", write: () => undefined });

const done = <T>(value: T) => Promise.resolve(value);

/** The ports in memory, and what the homeserver and the API were asked. */
function memory() {
  const rows: BrowserRow[] = [];
  const burnt = new Set<string>();
  const calls: string[] = [];
  const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
  let minted = 0;
  const browsers: Browsers = {
    find: (hash, did) => done(rows.find((r) => hex(r.browserHash) === hex(hash) && r.did === did) ?? null),
    findDevice: (hash, device) =>
      done(rows.find((r) => hex(r.browserHash) === hex(hash) && r.deviceId === device) ?? null),
    add: (row) => {
      if (rows.some((r) => hex(r.browserHash) === hex(row.browserHash) && r.did === row.did)) return done("taken");
      rows.push(row);
      return done("added");
    },
    renew: (row, sessionId, sessionRef) => {
      const at = rows.findIndex((r) => r.id === row.id);
      if (at !== -1) rows[at] = { ...row, sessionId, sessionRef };
      return done(at !== -1);
    },
    remove: (row) => {
      rows.splice(
        rows.findIndex((r) => r.id === row.id),
        1,
      );
      return done(undefined);
    },
    findSession: (sessionRef) => done(rows.filter((r) => r.sessionRef === sessionRef)),
    burn: (jti) => done(!burnt.has(jti) && Boolean(burnt.add(jti))),
    erase: (localpart) => {
      for (const row of rows.filter((r) => r.localpart === localpart)) rows.splice(rows.indexOf(row), 1);
      for (const [id, p] of kept) if (p.localpart === localpart) kept.delete(id);
      return done(undefined);
    },
  };
  let serverDown = false;
  let vaultless = () => done(true);
  const chat: ChatServer = {
    // The fake homeserver reads the member from the forwarded ticket, as the real one does after checking it.
    logIn: (ticket, localpart, device) => {
      const claims = JSON.parse(Buffer.from(ticket.split(".")[1] ?? "", "base64url").toString()) as {
        localpart: string;
      };
      calls.push(`logIn ${localpart} ${device}`);
      if (claims.localpart !== localpart) return done("refused" as const);
      if (serverDown) return done("unavailable" as const);
      minted += 1;
      return done({ token: `token-${minted}`, expiresAt: "2026-12-03T12:00:00.000Z" });
    },
    logOut: (token) => {
      calls.push(`logOut ${token}`);
      return done(undefined);
    },
    endDevice: (row) => {
      calls.push(`end ${row.localpart} ${row.deviceId}`);
      return done(!serverDown);
    },
    envelope: (ticket) => done(`envelope:${ticket}`),
    archive: (localpart) => {
      calls.push(`archive ${localpart}`);
      return done(serverDown ? ("unavailable" as const) : ("archived" as const));
    },
    vaultless: (token, userId) => {
      calls.push(`vaultless ${token} ${userId}`);
      return vaultless();
    },
  };
  const claimed = new Map<string, { id: string; until: number }>();
  const claims: SetupClaims = {
    claim: (row, seconds, takeOver) => {
      const held = claimed.get(row.localpart);
      if (held && held.id !== row.id && held.until > NOW && !takeOver) return done("elsewhere" as const);
      claimed.set(row.localpart, { id: row.id, until: NOW + seconds * 1000 });
      return done("claimed" as const);
    },
    release: (row) => {
      if (claimed.get(row.localpart)?.id === row.id) claimed.delete(row.localpart);
      return done(undefined);
    },
  };
  const pushed = new Map<string, { did: string; unread: number | null }>();
  const pushKeys: PushKeys = {
    issue: (row, hash) => done(void pushed.set(hex(hash), { did: row.did, unread: null })),
    record: (hash, unread) => {
      const entry = pushed.get(hex(hash));
      if (entry && unread !== null) entry.unread = unread;
      return done(entry !== undefined);
    },
    latest: (did) => done([...pushed.values()].findLast((e) => e.did === did && e.unread !== null)?.unread ?? null),
  };
  const asked: string[] = [];
  const lookups: Lookups = {
    contact: (viewer, did) => {
      asked.push(`contact ${viewer.did} ${viewer.sessionRef} ${did}`);
      if (did === FOLLOWS_NOT) return done("limited" as const);
      return done(did === OTHER ? { value: LOCAL } : null);
    },
    name: (viewer, localpart) => {
      asked.push(`name ${viewer.did} ${viewer.sessionRef} ${localpart}`);
      return done({
        value: "Other",
        handle: "other.example.com",
        official: true,
        newMember: true,
        keyResetAt: "2026-12-10T08:00:00.000Z",
      });
    },
    endDevice: () => expect.unreachable(),
    passkeys: (viewer, has) => {
      asked.push(`passkeys ${viewer.did} ${has}`);
      return done(true);
    },
    setup: (viewer, state) => {
      asked.push(`setup ${viewer.did} ${state}`);
      return done(true);
    },
    deleteMedia: (viewer, mediaId) => {
      asked.push(`delete media ${viewer.did} ${viewer.sessionRef} ${mediaId}`);
      return done(mediaId.startsWith("Z") ? ("not_found" as const) : ("done" as const));
    },
    block: (viewer, localpart) => {
      asked.push(`block ${viewer.did} ${localpart}`);
      return done("done" as const);
    },
    report: (viewer, localpart, report) => {
      asked.push(`report ${viewer.did} ${localpart} ${JSON.stringify(report)}`);
      return done(localpart === LOCAL ? ("done" as const) : ("not_found" as const));
    },
    spaceCopyStatus: (viewer) => {
      asked.push(`copy status ${viewer.did} ${viewer.sessionRef}`);
      const savedAt = copy.file === null ? null : "2026-12-03T12:00:00.000Z";
      return done({ available: true, writable: true, savedAt, keyCount: null });
    },
    saveSpaceCopy: (viewer, file, keyCount) => {
      asked.push(`copy save ${viewer.did} ${file.length} ${keyCount}`);
      copy.file = file;
      return done(true);
    },
    readSpaceCopy: (viewer) => {
      asked.push(`copy read ${viewer.did}`);
      return done(copy.file === null ? null : { value: copy.file });
    },
    verifyPasskey: (viewer, _challenge, assertion) => {
      asked.push(`verify passkey ${viewer.did} ${viewer.sessionRef}`);
      return done(webPasskeys.has(assertion.id) ? assertion.id : null);
    },
  };
  const copy = { file: null as string | null };
  const kept = new Map<string, StoredPasskey>();
  // Ids the API would find to be the member's unset.sh passkeys.
  const webPasskeys = new Set<string>();
  const challenges = new Map<string, Uint8Array>();
  const retired: StoredPasskey[] = [];
  const retiredChallenges = new Map<string, Uint8Array>();
  const passkeys: Passkeys = {
    find: (id) => done(kept.get(id) ?? null),
    list: (localpart) =>
      done(
        [...kept.values()]
          .filter((p) => p.localpart === localpart)
          .map((p) => ({
            id: p.credentialId,
            createdAt: new Date(NOW).toISOString(),
            lastUsedAt: null,
            unlocks: p.wrappedKey !== null,
            rp: p.rp,
          })),
      ),
    forgetOne: (localpart, id) => {
      if (kept.get(id)?.localpart !== localpart) return done(null);
      kept.delete(id);
      return done([...kept.values()].filter((p) => p.localpart === localpart).length);
    },
    replaceable: (localpart, id) => done(kept.get(id)?.localpart === localpart ? kept.delete(id) : false),
    add: (p) => done(kept.has(p.credentialId) ? "taken" : (kept.set(p.credentialId, p), "added")),
    count: (id, from, to) => {
      const p = kept.get(id);
      if (p?.signCount !== from) return done(false);
      kept.set(id, { ...p, signCount: to });
      return done(true);
    },
    forget: (localpart) =>
      done(
        kept.forEach((p, id) => {
          if (p.localpart !== localpart) return;
          kept.delete(id);
          if (p.wrappedKey !== null) retired.unshift(p);
        }),
      ),
    retired: (localpart) =>
      done(retired.filter((p) => p.localpart === localpart).map((p) => ({ credentialId: p.credentialId, rp: p.rp }))),
    findRetired: (localpart, id) => {
      const copies = retired.filter((p) => p.localpart === localpart && p.credentialId === id);
      const [newest] = copies;
      if (newest === undefined) return done(null);
      const wrappedKeys = copies.flatMap((p) => (p.wrappedKey === null ? [] : [p.wrappedKey]));
      return done({ ...newest, signCount: Math.max(...copies.map((p) => p.signCount)), wrappedKeys });
    },
    countRetired: (localpart, id, _from, to) => {
      for (const [i, p] of retired.entries())
        if (p.localpart === localpart && p.credentialId === id) retired[i] = { ...p, signCount: to };
      return done(true);
    },
    forgetRetired: (localpart) =>
      done(void retired.splice(0, retired.length, ...retired.filter((p) => p.localpart !== localpart))),
    offerRetired: (row, challenge) => done(void retiredChallenges.set(row.id, challenge)),
    takeRetired: (row) => {
      const challenge = retiredChallenges.get(row.id) ?? null;
      retiredChallenges.delete(row.id);
      return done(challenge);
    },
    offer: (row, challenge) => done(void challenges.set(row.id, challenge)),
    take: (row) => {
      const challenge = challenges.get(row.id) ?? null;
      challenges.delete(row.id);
      return done(challenge);
    },
    held: (row) => done(challenges.has(row.id)),
    salt: (localpart, fresh) => done(salts.get(localpart) ?? (salts.set(localpart, fresh), fresh)),
  };
  const salts = new Map<string, Uint8Array>();
  return {
    rows,
    calls,
    asked,
    kept,
    retired,
    webPasskeys,
    ports: { browsers, chat, claims, pushKeys, lookups, passkeys },
    down: () => {
      serverDown = true;
    },
    vault: (answer: () => Promise<boolean>) => {
      vaultless = answer;
    },
  };
}

let world: ReturnType<typeof memory>;
let app: ReturnType<typeof createDoor>;
/** How far the door's clock has moved past NOW, for the limits' windows. */
let later = 0;
beforeEach(() => {
  world = memory();
  later = 0;
  let n = 0;
  app = createDoor({
    origin: ORIGIN,
    webOrigin: WEB,
    serverName: "unset.cc",
    notifyUrl: "http://10.250.38.19:8090/_matrix/push/v1/notify",
    page: { html: "<!doctype html><title>chat</title>", files: new Map() },
    apiKeys: new Map([["api", api.publicKey]]),
    ...world.ports,
    rp: { origin: ORIGIN, rpId: "unset.cc" },
    random: (bytes) => new Uint8Array(bytes).fill(++n),
    now: () => new Date(NOW + later),
    log: silent,
  });
});

const countDoor = () =>
  createCountDoor({
    keys: world.ports.pushKeys,
    apiKeys: new Map([["api", api.publicKey]]),
    browsers: world.ports.browsers,
    passkeys: world.ports.passkeys,
    chat: world.ports.chat,
    now: () => new Date(NOW),
    log: silent,
  });
const endSessions = (claims: Record<string, string | number> = {}) =>
  signEnvelope(api.privateKey, "api", {
    aud: "chat-door",
    jti: crypto.randomUUID().replaceAll("-", ""),
    exp: NOW / 1000 + 60,
    cmd: "end_sessions",
    sessionRef: SESSION_REF,
    ...claims,
  });
const postCount = async (
  path:
    | "/sessions/end"
    | "/count"
    | "/accounts/erase"
    | "/accounts/passkeys"
    | "/accounts/passkeys/forget"
    | "/accounts/passkeys/forget-retired",
  envelope: string | Promise<string>,
  door: { handle(r: Request): Promise<Response> } = countDoor(),
) =>
  door.handle(
    new Request(`http://10.250.38.19:8090${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ envelope: await envelope }),
    }),
  );
const postEnd = (envelope: string | Promise<string>, door?: { handle(r: Request): Promise<Response> }) =>
  postCount("/sessions/end", envelope, door);
/** The API's `count` for a DID (apps/api adapters/chat-door createChatCount). */
const countFor = (claims: Record<string, string | number> = {}) =>
  signEnvelope(api.privateKey, "api", {
    aud: "chat-door",
    jti: crypto.randomUUID().replaceAll("-", ""),
    exp: NOW / 1000 + 60,
    cmd: "count",
    did: DID,
    ...claims,
  });

const ticket = (claims: Record<string, string | number> = {}) =>
  signEnvelope(api.privateKey, "api", {
    aud: "chat-door",
    jti: crypto.randomUUID().replaceAll("-", ""),
    exp: NOW / 1000 + 60,
    did: DID,
    localpart: LOCAL,
    sessionRef: SESSION_REF,
    state: STATE,
    gate: "passkey",
    ...claims,
  });
const post = (path: string, body: unknown, cookies: Record<string, string> = {}, origin = ORIGIN) =>
  app.handle(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        cookie: Object.entries(cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
      },
      body: JSON.stringify(body),
    }),
  );
const setCookies = (response: Response) => response.headers.getSetCookie();
const browserOf = (response: Response) =>
  setCookies(response)
    .find((c) => c.startsWith(`${BROWSER_COOKIE}=`))
    ?.split(";")[0]
    ?.slice(BROWSER_COOKIE.length + 1) as string;
const redeemed = async (cookies: Record<string, string> = { [STATE_COOKIE]: STATE }, path = "/sign-in/redeem") => {
  const response = await post(path, { ticket: await ticket() }, cookies);
  return { response, body: (await response.json()) as Record<string, unknown> };
};

describe("POST /sign-in/redeem", () => {
  test("signs a new browser in on a fresh device with its own lock key, and sets the browser cookie", async () => {
    const { response, body } = await redeemed();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ token: "token-1", userId: `@${LOCAL}:unset.cc`, newDevice: true, returnTo: "/" });
    expect(String(body.deviceId)).toMatch(/^[A-Z0-9]{16}$/);
    expect(Buffer.from(String(body.lockKey), "base64url")).toHaveLength(32);
    expect(world.calls).toEqual([`logIn ${LOCAL} ${String(body.deviceId)}`]);
    expect(body.expiresAt).toBe("2026-12-03T12:00:00.000Z");
    expect(world.rows).toHaveLength(1);
    const cookie = setCookies(response).find((c) => c.startsWith(`${BROWSER_COOKIE}=`)) ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Strict");
    expect(setCookies(response).find((c) => c.startsWith(`${STATE_COOKIE}=`))).toContain("Max-Age=0");
  });

  test("past 10 redeems a minute from one browser it is 429 before the ticket is read; another browser still redeems", async () => {
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await redeemed()).response.status);
    expect(statuses.slice(0, 10).every((status) => status !== 429)).toBe(true);
    expect(statuses[10]).toBe(429);
    const calls = world.calls.length;
    expect((await redeemed()).body).toMatchObject({ code: "rate_limited" });
    expect(world.calls).toHaveLength(calls);
    // Callers with no cookie at all share one bucket, so they cannot spend another browser's.
    for (let i = 0; i < 10; i++) await post("/sign-in/redeem", { ticket: await ticket() });
    expect((await post("/sign-in/redeem", { ticket: await ticket() })).status).toBe(429);
    const other = "T".repeat(43);
    expect((await redeemed({ [STATE_COOKIE]: other })).response.status).toBe(401);
  });

  test("a replayed ticket, an expired one and another browser's one-time value are 401, before the homeserver", async () => {
    const used = await ticket();
    expect((await post("/sign-in/redeem", { ticket: used }, { [STATE_COOKIE]: STATE })).status).toBe(200);
    world.calls.length = 0;
    const refusals = [
      await post("/sign-in/redeem", { ticket: used }, { [STATE_COOKIE]: STATE }),
      await post("/sign-in/redeem", { ticket: await ticket({ exp: NOW / 1000 - 1 }) }, { [STATE_COOKIE]: STATE }),
      await post("/sign-in/redeem", { ticket: await ticket() }, { [STATE_COOKIE]: "T".repeat(43) }),
      await post("/sign-in/redeem", { ticket: await ticket() }),
      await post("/sign-in/redeem", { ticket: await ticket({ aud: "chat-server" }) }, { [STATE_COOKIE]: STATE }),
    ];
    for (const refused of refusals) {
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({ code: "ticket_refused" });
    }
    expect(world.calls).toEqual([]);
  });

  test("the same browser signs in again on its own device, so its keys and store still open after a session ended", async () => {
    const first = await redeemed();
    const browser = browserOf(first.response);
    const again = await redeemed({ [STATE_COOKIE]: STATE, [BROWSER_COOKIE]: browser });
    expect(again.body).toMatchObject({ deviceId: first.body.deviceId, lockKey: first.body.lockKey, newDevice: false });
    expect(world.calls.slice(1)).toEqual([`logIn ${LOCAL} ${String(first.body.deviceId)}`]);
    expect(world.rows).toHaveLength(1);
  });

  test("a sign-in that loses its row to a Log out ends the device it made again; one that loses a race keeps it", async () => {
    const first = await redeemed();
    const browser = browserOf(first.response);
    const [row] = world.rows;
    if (row === undefined) throw new Error("no row");
    // Renewed by another redeem first: the device is that redeem's now.
    world.ports.browsers.renew = () => Promise.resolve(false);
    expect((await redeemed({ [STATE_COOKIE]: STATE, [BROWSER_COOKIE]: browser })).response.status).toBe(409);
    expect(world.calls.filter((call) => call.startsWith("logOut"))).toEqual([]);
    // Logged out meanwhile: the device this sign-in made again is ended.
    world.ports.browsers.renew = () => {
      world.rows.length = 0;
      return Promise.resolve(false);
    };
    world.rows.push(row);
    expect((await redeemed({ [STATE_COOKIE]: STATE, [BROWSER_COOKIE]: browser })).response.status).toBe(409);
    expect(world.calls.at(-1)).toBe("logOut token-3");
  });

  test("the box's redeem keeps its cookies partitioned to unset.sh's frame", async () => {
    const { response } = await redeemed({ [STATE_COOKIE]: STATE }, "/sign-in/redeem?dock");
    const cookie = setCookies(response).find((c) => c.startsWith(`${BROWSER_COOKIE}=`)) ?? "";
    expect(cookie).toContain("SameSite=None");
    expect(cookie).toContain("Partitioned");
  });

  test("the homeserver down is 503 and keeps nothing", async () => {
    world.down();
    expect((await redeemed()).response.status).toBe(503);
    expect(world.rows).toEqual([]);
  });

  test("a POST from another origin, or with none, is refused before it runs", async () => {
    const response = await post("/sign-in/redeem", { ticket: await ticket() }, { [STATE_COOKIE]: STATE }, WEB);
    expect(response.status).toBe(403);
    expect(world.calls).toEqual([]);
  });
});

describe("chat passkeys", () => {
  const PAGE = { origin: ORIGIN, rpId: "unset.cc" };
  const SALT = new Uint8Array(32).fill(3);
  const WRAPPED = Buffer.alloc(48, 5).toString("base64url");
  const jtiOf = (token: string) =>
    (JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as { jti: string }).jti;

  /** A browser signed in with a step-up ticket that then adds a passkey with the challenge its sign-in drew. */
  const withPasskey = async () => {
    const { response, body } = await redeemed();
    const browser = { [BROWSER_COOKIE]: browserOf(response) };
    const key = softPasskey(new TextEncoder().encode(LOCAL));
    const made = key.create(PAGE, String(body.passkeyChallenge), SALT);
    const added = await post(
      "/passkeys",
      { deviceId: body.deviceId, response: made.response, wrappedKey: WRAPPED },
      browser,
    );
    expect([added.status, await added.json()]).toEqual([200, { added: true }]);
    return { key, browser, deviceId: String(body.deviceId) };
  };

  test("a door-gated ticket redeems only with the member's passkey, and then releases its wrapped key", async () => {
    const { key } = await withPasskey();
    expect(world.asked).toEqual([`passkeys ${DID} true`]);
    const gated = await ticket({ gate: "door" });
    const bare = await post("/sign-in/redeem", { ticket: gated }, { [STATE_COOKIE]: STATE });
    expect([bare.status, await bare.json()]).toEqual([401, problem(401, "passkey_refused")]);
    // The member's passkeys, read without spending the ticket: the prompt offers only these.
    const listed = await post("/sign-in/passkeys", { ticket: gated });
    expect([listed.status, await listed.json()]).toEqual([200, { credentials: [key.id], web: null }]);
    const stepUp = await post("/sign-in/passkeys", { ticket: await ticket() });
    expect(stepUp.status).toBe(401);
    // The refusal came before the ticket and the one-time value were spent: with the assertion the same ticket redeems.
    expect(bare.headers.get("set-cookie") ?? "").not.toContain(STATE_COOKIE);
    const assertion = key.get(PAGE, signInChallenge(jtiOf(gated)), SALT).response;
    const opened = await post("/sign-in/redeem", { ticket: gated, assertion }, { [STATE_COOKIE]: STATE });
    expect(opened.status).toBe(200);
    expect(((await opened.json()) as { wrappedKey: unknown }).wrappedKey).toBe(WRAPPED);
    // The same assertion for another ticket is stale.
    const other = await post(
      "/sign-in/redeem",
      { ticket: await ticket({ gate: "door" }), assertion },
      {
        [STATE_COOKIE]: STATE,
      },
    );
    expect(other.status).toBe(401);
  });

  test("the member's unset.sh passkey links with the salt, then opens a door-gated ticket through the API", async () => {
    const { response, body } = await redeemed();
    const browser = { [BROWSER_COOKIE]: browserOf(response) };
    const deviceId = String(body.deviceId);
    expect((await post("/passkeys/salt", { deviceId }, {})).status).toBe(401);
    const salted = await post("/passkeys/salt", { deviceId }, browser);
    const { salt } = (await salted.json()) as { salt: string };
    expect(salt).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const web = softPasskey(new TextEncoder().encode("web"));
    world.webPasskeys.add(web.id);
    const linkAssertion = web.get({ origin: ORIGIN, rpId: "unset.sh" }, String(body.passkeyChallenge), SALT).response;
    const linked = await post("/passkeys/link", { deviceId, assertion: linkAssertion, wrappedKey: WRAPPED }, browser);
    expect([linked.status, await linked.json()]).toEqual([200, { added: true }]);
    expect(world.kept.get(web.id)).toMatchObject({
      rp: "web",
      publicKey: null,
    });
    // Its challenge is spent: neither the salt nor another link without a new sign-in.
    expect((await post("/passkeys/salt", { deviceId }, browser)).status).toBe(403);
    const gated = await ticket({ gate: "door" });
    // The salt only to the browser holding the hop's one-time value.
    const bare = await post("/sign-in/passkeys", { ticket: gated });
    expect(await bare.json()).toEqual({ credentials: [], web: null });
    const listed = await post("/sign-in/passkeys", { ticket: gated }, { [STATE_COOKIE]: STATE });
    expect(await listed.json()).toEqual({
      credentials: [],
      web: { credentials: [web.id], salt },
    });
    const assertion = web.get({ origin: ORIGIN, rpId: "unset.sh" }, signInChallenge(jtiOf(gated)), SALT).response;
    const opened = await post("/sign-in/redeem", { ticket: gated, assertion }, { [STATE_COOKIE]: STATE });
    expect(opened.status).toBe(200);
    expect(((await opened.json()) as { wrappedKey: unknown }).wrappedKey).toBe(WRAPPED);
    expect(world.asked).toContain(`verify passkey ${DID} ${SESSION_REF}`);
  });

  test("a door-gated ticket redeems without a passkey on a browser this member signed in on before", async () => {
    const { browser } = await withPasskey();
    const known = await post(
      "/sign-in/redeem",
      { ticket: await ticket({ gate: "door" }) },
      { ...browser, [STATE_COOKIE]: STATE },
    );
    expect(known.status).toBe(200);
    // No passkey was asked, so no wrapped key leaves: the browser's own device already holds the keys.
    expect((await known.json()) as { wrappedKey: unknown; newDevice: unknown }).toMatchObject({
      wrappedKey: null,
      newDevice: false,
    });
    // A cookie that names no row of this member's is a new browser.
    const stranger = { [BROWSER_COOKIE]: "a".repeat(43) };
    const unknown = await post(
      "/sign-in/redeem",
      { ticket: await ticket({ gate: "door" }) },
      { ...stranger, [STATE_COOKIE]: STATE },
    );
    expect([unknown.status, await unknown.json()]).toEqual([401, problem(401, "passkey_refused")]);
  });

  test("a registration needs the sign-in's challenge, once; forget tells the API before the passkeys go", async () => {
    const { key, browser, deviceId } = await withPasskey();
    const again = key.create(PAGE, Buffer.alloc(32).toString("base64url"), SALT);
    const late = await post("/passkeys", { deviceId, response: again.response, wrappedKey: null }, browser);
    expect([late.status, await late.json()]).toEqual([403, problem(403, "sign_in_again")]);
    // An old row's cookie, its sign-in's challenge spent, cannot forget them either.
    const old = await post("/passkeys/forget", { deviceId }, browser);
    expect([old.status, await old.json()]).toEqual([403, problem(403, "sign_in_again")]);
    expect(world.kept.size).toBe(1);
    // A browser fresh from its sign-in can, as the page does after a setup.
    const fresh = await redeemed();
    const freshBrowser = { [BROWSER_COOKIE]: browserOf(fresh.response) };
    const forgot = await post("/passkeys/forget", { deviceId: String(fresh.body.deviceId) }, freshBrowser);
    expect([forgot.status, await forgot.json()]).toEqual([200, { forgotten: true }]);
    expect(world.asked.at(-1)).toBe(`passkeys ${DID} false`);
    expect(world.kept.size).toBe(0);
    expect((await post("/passkeys/forget", { deviceId }, {})).status).toBe(401);
  });

  test("after a reset the old passkey opens its old wrapped key for this member's browser, once per challenge", async () => {
    const { key } = await withPasskey();
    const fresh = await redeemed();
    const browser = { [BROWSER_COOKIE]: browserOf(fresh.response) };
    const deviceId = String(fresh.body.deviceId);
    expect((await post("/passkeys/retired", { deviceId }, browser)).status).toBe(404);
    await post("/passkeys/forget", { deviceId }, browser);
    expect((await post("/passkeys/retired", { deviceId }, {})).status).toBe(401);
    const offered = await post("/passkeys/retired", { deviceId }, browser);
    const offer = (await offered.json()) as { challenge: string; credentials: unknown; salt: unknown };
    expect([offered.status, offer.credentials, offer.salt]).toEqual([200, [{ id: key.id, rp: "door" }], null]);
    const assertion = key.get(PAGE, offer.challenge, SALT).response;
    const opened = await post("/passkeys/retired/open", { deviceId, assertion }, browser);
    expect([opened.status, await opened.json()]).toEqual([200, { wrappedKeys: [WRAPPED] }]);
    const again = await post("/passkeys/retired/open", { deviceId, assertion }, browser);
    expect([again.status, await again.json()]).toEqual([403, problem(403, "expired")]);
    const stale = key.get(PAGE, Buffer.alloc(32, 1).toString("base64url"), SALT).response;
    await post("/passkeys/retired", { deviceId }, browser);
    const refused = await post("/passkeys/retired/open", { deviceId, assertion: stale }, browser);
    expect([refused.status, await refused.json()]).toEqual([400, problem(400, "passkey_refused")]);
  });
});

describe("the routes behind the browser cookie", () => {
  const signedIn = async () => {
    const { response, body } = await redeemed();
    return { browser: { [BROWSER_COOKIE]: browserOf(response) }, deviceId: String(body.deviceId) };
  };

  test("log-out ends the device, then forgets the row and its lock key", async () => {
    const { browser, deviceId } = await signedIn();
    const response = await post("/log-out", { deviceId }, browser);
    expect(await response.json()).toEqual({ signedOut: true });
    expect(world.calls.at(-1)).toBe(`end ${LOCAL} ${deviceId}`);
    expect(world.rows).toEqual([]);
  });

  test("archiving the vault asks the module for the member this browser's device signed in as", async () => {
    const { browser, deviceId } = await signedIn();
    expect(await (await post("/vault/archive", { deviceId }, browser)).json()).toEqual({ archived: true });
    expect(world.calls.at(-1)).toBe(`archive ${LOCAL}`);
    expect((await post("/vault/archive", { deviceId }, { [BROWSER_COOKIE]: "Z".repeat(43) })).status).toBe(401);
    expect((await post("/vault/archive", { deviceId }, browser, "https://evil.example")).status).toBe(403);
  });

  test("log-out keeps the row when the device could not be ended", async () => {
    const { browser, deviceId } = await signedIn();
    world.down();
    expect((await post("/log-out", { deviceId }, browser)).status).toBe(503);
    expect(world.rows).toHaveLength(1);
  });

  test("a second browser of the account cannot claim setup while the first holds it", async () => {
    const first = await signedIn();
    const second = await signedIn();
    expect(await (await post("/setup/claim", { deviceId: first.deviceId }, first.browser)).json()).toEqual({
      claimed: true,
    });
    const refused = await post("/setup/claim", { deviceId: second.deviceId }, second.browser);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "setup_elsewhere" });
    await post("/setup/release", { deviceId: first.deviceId }, first.browser);
    expect((await post("/setup/claim", { deviceId: second.deviceId }, second.browser)).status).toBe(200);
  });

  test("a release follows a written vault: the API hears the key is saved; a stuck setup is told as such", async () => {
    const { browser, deviceId } = await signedIn();
    world.asked.length = 0;
    await post("/setup/claim", { deviceId }, browser);
    expect(world.asked).toEqual([]);
    expect(await (await post("/setup/release", { deviceId, saved: true }, browser)).json()).toEqual({ released: true });
    expect(await (await post("/setup/interrupted", { deviceId }, browser)).json()).toEqual({ reported: true });
    expect(world.asked).toEqual([`setup ${DID} key_saved`, `setup ${DID} needs_attention`]);
  });

  test("the page's pagehide release gives the claim back and tells the API nothing; one with no origin is refused", async () => {
    const first = await signedIn();
    const second = await signedIn();
    world.asked.length = 0;
    await post("/setup/claim", { deviceId: first.deviceId }, first.browser);
    // The page's keepalive fetch: a same-origin POST, so Origin and the strict cookie come with it.
    const hidden = (origin: string) => post("/setup/release", { deviceId: first.deviceId }, first.browser, origin);
    expect((await hidden("null")).status).toBe(403);
    expect((await post("/setup/claim", { deviceId: second.deviceId }, second.browser)).status).toBe(409);
    expect((await hidden(ORIGIN)).status).toBe(200);
    expect((await post("/setup/claim", { deviceId: second.deviceId }, second.browser)).status).toBe(200);
    expect(world.asked).toEqual([]);
  });

  test("another browser takes a live claim over; the first, claiming again before its vault, is refused", async () => {
    const first = await signedIn();
    const second = await signedIn();
    await post("/setup/claim", { deviceId: first.deviceId }, first.browser);
    expect((await post("/setup/claim", { deviceId: second.deviceId }, second.browser)).status).toBe(409);
    const takeOver = { deviceId: second.deviceId, takeOver: true };
    expect(await (await post("/setup/claim", takeOver, second.browser)).json()).toEqual({ claimed: true });
    expect((await post("/setup/claim", { deviceId: first.deviceId }, first.browser)).status).toBe(409);
    // Only `true` takes over.
    expect((await post("/setup/claim", { deviceId: first.deviceId, takeOver: false }, first.browser)).status).toBe(400);
  });

  test("a redeem with a reset ticket of the same hop answers its envelope for the reset, once", async () => {
    const redeemWith = async (reset: string, path = "/sign-in/redeem") =>
      (await (await post(path, { ticket: await ticket(), reset }, { [STATE_COOKIE]: STATE })).json()) as Record<
        string,
        unknown
      >;
    const second = await ticket({ gate: "reset" });
    const answered = await redeemWith(second);
    expect(answered.resetEnvelope).toBe(`envelope:${second}`);
    // The vault check reads the account with the token this redeem just minted.
    expect(world.calls.at(-1)).toBe(`vaultless ${String(answered.token)} @${LOCAL}:unset.cc`);
    // Spent, another hop's, another member's, a step-up or door gate, another key's, or not a ticket: no envelope.
    for (const refused of [
      second,
      await ticket({ state: "T".repeat(43), gate: "reset" }),
      await ticket({ localpart: "b".repeat(24), gate: "reset" }),
      await ticket({ did: OTHER, gate: "reset" }),
      await ticket(),
      await ticket({ gate: "door" }),
      await ticket({ aud: "chat-server", gate: "reset" }),
      "not-a-ticket",
    ]) {
      const body = await redeemWith(refused);
      expect(body.token).toBeString();
      expect(body.resetEnvelope).toBeNull();
    }
    expect((await redeemed()).body.resetEnvelope).toBeNull();
  });

  test("a redeem with the API's force-reset ticket wraps it in the door's envelope, only for the member signed in", async () => {
    // The door holds no erase key: Synapse checks the inner signature. The fake reads the claims as the door does.
    const erase = (claims: Record<string, string>) =>
      `e30.${Buffer.from(JSON.stringify({ aud: "chat-server", localpart: LOCAL, cmd: "force_reset", ...claims })).toString("base64url")}.c2ln`;
    const redeemWith = async (forceReset: string, signIn?: string, extra: object = {}, path = "/sign-in/redeem") =>
      (await (
        await post(path, { ticket: signIn ?? (await ticket()), forceReset, ...extra }, { [STATE_COOKIE]: STATE })
      ).json()) as Record<string, unknown>;
    const mine = erase({});
    expect((await redeemWith(mine)).forceResetEnvelope).toBe(`envelope:${mine}`);
    for (const refused of [
      erase({ localpart: "b".repeat(24) }),
      erase({ cmd: "erase" }),
      erase({ aud: "chat-door" }),
      "not-a-ticket",
    ]) {
      const body = await redeemWith(refused);
      expect(body.token).toBeString();
      expect(body.forceResetEnvelope).toBeNull();
    }
    // Only after the unset.sh step-up (gate passkey), never beside a reset, never in the box.
    expect((await redeemWith(mine, await ticket({ gate: "door" }))).forceResetEnvelope ?? null).toBeNull();
    expect(
      (await redeemWith(mine, undefined, { reset: await ticket({ gate: "reset" }) })).forceResetEnvelope,
    ).toBeNull();
    expect((await redeemWith(mine, undefined, {}, "/sign-in/redeem?dock")).forceResetEnvelope).toBeNull();
  });

  test("a reset envelope only for an account with no key backup and no vault key; an error refuses too", async () => {
    for (const answer of [() => Promise.resolve(false), () => Promise.reject(new Error("down"))]) {
      world.vault(answer);
      const reset = await ticket({ gate: "reset" });
      const response = await post("/sign-in/redeem", { ticket: await ticket(), reset }, { [STATE_COOKIE]: STATE });
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.token).toBeString();
      expect(body.resetEnvelope).toBeNull();
    }
    // Never in the box, even for a vaultless account.
    world.vault(() => Promise.resolve(true));
    const reset = await ticket({ gate: "reset" });
    const box = await post("/sign-in/redeem?dock", { ticket: await ticket(), reset }, { [STATE_COOKIE]: STATE });
    const body = (await box.json()) as Record<string, unknown>;
    expect(body.token).toBeString();
    expect(body.resetEnvelope).toBeNull();
  });

  test("a device the browser does not hold is 401, and another browser's log-out ends nothing", async () => {
    const { deviceId } = await signedIn();
    const stranger = { [BROWSER_COOKIE]: "Z".repeat(43) };
    for (const path of ["/setup/claim", "/setup/release", "/setup/interrupted", "/push/key"]) {
      expect((await post(path, { deviceId }, stranger)).status).toBe(401);
    }
    expect((await post("/chat-id", { deviceId, did: OTHER }, stranger)).status).toBe(401);
    expect((await post("/log-out", { deviceId }, {})).status).toBe(401);
    expect((await post("/log-out", { deviceId }, stranger)).status).toBe(200);
    expect(world.calls.filter((call) => call.startsWith("revoke"))).toEqual([]);
    expect(world.rows).toHaveLength(1);
  });

  test("past 30 device calls a minute one browser gets 429 before its device is looked up", async () => {
    const forged = { [BROWSER_COOKIE]: "F".repeat(43) };
    const calls = ["/log-out", "/vault/archive", "/setup/claim", "/setup/release", "/setup/interrupted", "/push/key"];
    for (let i = 0; i < 30; i++)
      expect((await post(calls[i % calls.length] ?? "", { deviceId: "D".repeat(16) }, forged)).status).not.toBe(429);
    expect((await post("/push/key", { deviceId: "D".repeat(16) }, forged)).status).toBe(429);
    const { browser, deviceId } = await signedIn();
    expect((await post("/push/key", { deviceId }, browser)).status).toBe(200);
  });

  test("past 120 lookups a minute one browser gets 429 and the API is not asked; another browser still is", async () => {
    const { browser, deviceId } = await signedIn();
    const statuses = new Set<number>();
    for (let i = 0; i < 120; i++) {
      const path = i % 2 === 0 ? "/chat-id" : "/chat-name";
      const body = i % 2 === 0 ? { deviceId, did: OTHER } : { deviceId, chatId: `@${LOCAL}:unset.cc` };
      statuses.add((await post(path, body, browser)).status);
    }
    expect([...statuses]).toEqual([200]);
    const asked = world.asked.length;
    const limited = await post("/chat-id", { deviceId, did: OTHER }, browser);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: "rate_limited" });
    expect((await post("/chat-name", { deviceId, chatId: `@${LOCAL}:unset.cc` }, browser)).status).toBe(429);
    expect(world.asked).toHaveLength(asked);
    // Another browser's cookie has its own bucket (401 here: it holds no device).
    expect((await post("/chat-id", { deviceId, did: OTHER }, { [BROWSER_COOKIE]: "B".repeat(43) })).status).toBe(401);
  });

  test("the chat id and the partner's name are asked as the member this browser signed in as", async () => {
    const { browser, deviceId } = await signedIn();
    expect(await (await post("/chat-id", { deviceId, did: OTHER }, browser)).json()).toEqual({
      chatId: `@${LOCAL}:unset.cc`,
      friend: false,
    });
    expect((await post("/chat-id", { deviceId, did: DID }, browser)).status).toBe(404);
    const named = await post("/chat-name", { deviceId, chatId: `@${LOCAL}:unset.cc` }, browser);
    expect(await named.json()).toEqual({
      name: "Other",
      handle: "other.example.com",
      official: true,
      newMember: true,
      keyResetAt: "2026-12-10T08:00:00.000Z",
    });
    // The viewer is the row's member and the reference of the unset.sh session that signed the row in.
    const as = `${DID} ${SESSION_REF}`;
    expect(world.asked).toEqual([`contact ${as} ${OTHER}`, `contact ${as} ${DID}`, `name ${as} ${LOCAL}`]);
    expect((await post("/chat-name", { deviceId, chatId: `@${LOCAL}:elsewhere.example` }, browser)).status).toBe(404);
  });

  test("a new member asking for someone who does not follow them is told so, not that chat is down", async () => {
    const { browser, deviceId } = await signedIn();
    const refused = await post("/chat-id", { deviceId, did: FOLLOWS_NOT }, browser);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "new_member_limit" });
  });

  test("a sent file's deletion goes to the API as this browser's member; an id of another form is never asked", async () => {
    const { browser, deviceId } = await signedIn();
    const mediaId = "AbCdEfGhIjKlMnOpQrStUvWx";
    expect(await (await post("/media/delete", { deviceId, mediaId }, browser)).json()).toEqual({ deleted: true });
    expect((await post("/media/delete", { deviceId, mediaId: "Z".repeat(24) }, browser)).status).toBe(404);
    expect((await post("/media/delete", { deviceId, mediaId: "../../x" }, browser)).status).toBe(400);
    expect((await post("/media/delete", { deviceId, mediaId }, {})).status).toBe(401);
    expect(world.asked).toEqual([
      `delete media ${DID} ${SESSION_REF} ${mediaId}`,
      `delete media ${DID} ${SESSION_REF} ${"Z".repeat(24)}`,
    ]);
  });

  test("a block and a report go to the API as this browser's member, at most 10 a minute", async () => {
    const { browser, deviceId } = await signedIn();
    const chatId = `@${LOCAL}:unset.cc`;
    expect(await (await post("/block", { deviceId, chatId }, browser)).json()).toEqual({ done: true });
    const report = { reason: "spam", earlier: [], message: { mine: false, at: 1, text: "buy now" } };
    expect((await post("/report", { deviceId, chatId, ...report }, browser)).status).toBe(200);
    expect(
      (await post("/report", { deviceId, chatId: `@${"z".repeat(24)}:unset.cc`, ...report }, browser)).status,
    ).toBe(404);
    expect((await post("/block", { deviceId, chatId: `@${LOCAL}:elsewhere.example` }, browser)).status).toBe(404);
    const late = { ...report, message: { ...report.message, at: 8_640_000_000_000_001 } };
    expect((await post("/report", { deviceId, chatId, ...late }, browser)).status).toBe(400);
    expect(world.asked).toEqual([
      `block ${DID} ${LOCAL}`,
      `report ${DID} ${LOCAL} ${JSON.stringify(report)}`,
      `report ${DID} ${"z".repeat(24)} ${JSON.stringify(report)}`,
    ]);
    for (let i = 0; i < 6; i++) await post("/block", { deviceId, chatId }, browser);
    expect((await post("/block", { deviceId, chatId }, browser)).status).toBe(429);
    expect((await post("/report", { deviceId, chatId, ...report }, browser)).status).toBe(429);
    // Each forged cookie is a browser of its own, refused with no device; the member's other browsers share 20 a minute.
    for (let i = 0; i < 30; i++) {
      expect((await post("/block", { deviceId, chatId }, { [BROWSER_COOKIE]: `${i}`.padStart(43, "Z") })).status).toBe(
        401,
      );
    }
    const second = await signedIn();
    for (let i = 0; i < 10; i++) {
      expect((await post("/block", { deviceId: second.deviceId, chatId }, second.browser)).status).toBe(200);
    }
    const third = await signedIn();
    expect((await post("/block", { deviceId: third.deviceId, chatId }, third.browser)).status).toBe(429);
  });

  /** POST /space-copy as a browser's fetch sends it: the device in the query, the body's length declared. */
  const saveCopy = (deviceId: string, body: unknown, cookies: Record<string, string>, origin = ORIGIN) => {
    const text = JSON.stringify(body);
    return app.handle(
      new Request(`${ORIGIN}/space-copy?deviceId=${deviceId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": `${Buffer.byteLength(text)}`,
          origin,
          cookie: Object.entries(cookies)
            .map(([k, v]) => `${k}=${v}`)
            .join("; "),
        },
        body: text,
      }),
    );
  };

  test("the key copy goes to the API as this browser's member and comes back; a body past its size is refused", async () => {
    const { browser, deviceId } = await signedIn();
    world.asked.length = 0;
    expect(await (await post("/space-copy/status", { deviceId }, browser)).json()).toEqual({
      available: true,
      writable: true,
      savedAt: null,
      keyCount: null,
    });
    expect((await post("/space-copy/read", { deviceId }, browser)).status).toBe(404);
    const file = "A".repeat(5_000_000);
    expect(await (await saveCopy(deviceId, { file, keyCount: 9 }, browser)).json()).toEqual({ saved: true });
    expect(await (await post("/space-copy/read", { deviceId }, browser)).json()).toEqual({ file });
    expect(world.asked).toEqual([
      `copy status ${DID} ${SESSION_REF}`,
      `copy read ${DID}`,
      `copy save ${DID} 5000000 9`,
      `copy read ${DID}`,
    ]);
    expect((await saveCopy(deviceId, { file: "A".repeat(7_000_000), keyCount: 1 }, browser)).status).toBe(413);
    expect((await saveCopy(deviceId, { file: "not base64url!", keyCount: 1 }, browser)).status).toBe(400);
    expect((await saveCopy(deviceId, { file: "AA", keyCount: -1 }, browser)).status).toBe(400);
    const sized = (path: string, length: number, extra: Record<string, string> = {}) =>
      app.handle(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN, "content-length": `${length}`, ...extra },
          body: "{}",
        }),
      );
    expect((await sized("/space-copy/read", 8193)).status).toBe(413);
    expect((await sized("/space-copy", 8_000_000)).status).toBe(413);
    expect((await sized("/log-out", 2, { "transfer-encoding": "chunked" })).status).toBe(411);
  });

  test("a large copy body is refused unread without this origin, a signed-in browser and its device, or a declared length", async () => {
    const { browser, deviceId } = await signedIn();
    world.asked.length = 0;
    // A body that would throw if anything read it: each refusal must come before the parse.
    const unread = (headers: Record<string, string>, query = `?deviceId=${deviceId}`) =>
      app.handle(
        new Request(`${ORIGIN}/space-copy${query}`, {
          method: "POST",
          headers: { "content-type": "application/json", "content-length": "6000000", ...headers },
          body: new ReadableStream({
            pull: () => {
              throw new Error("the body was read");
            },
          }),
        }),
      );
    const cookie = `${BROWSER_COOKIE}=${browser[BROWSER_COOKIE]}`;
    expect((await unread({ origin: "https://elsewhere.example", cookie })).status).toBe(403);
    expect((await unread({ origin: ORIGIN })).status).toBe(401);
    expect((await unread({ origin: ORIGIN, cookie: `${BROWSER_COOKIE}=${"Z".repeat(43)}` })).status).toBe(401);
    expect((await unread({ origin: ORIGIN, cookie }, "?deviceId=AAAAAAAAAAAAAAAA")).status).toBe(401);
    expect((await unread({ origin: ORIGIN, cookie }, "")).status).toBe(401);
    const noLength = new Request(`${ORIGIN}/space-copy?deviceId=${deviceId}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    });
    expect((await app.handle(noLength)).status).toBe(411);
    expect(world.asked).toEqual([]);
  });

  test("a member's pages write at most 3 key copies a minute and 10 an hour, and read at most 10 an hour", async () => {
    const { browser, deviceId } = await signedIn();
    const body = { file: "AA", keyCount: 1 };
    for (let i = 0; i < 3; i++) expect((await saveCopy(deviceId, body, browser)).status).toBe(200);
    expect((await saveCopy(deviceId, body, browser)).status).toBe(429);
    for (let minute = 1; minute <= 3; minute++) {
      later += 60_000;
      for (let i = 0; i < 3; i++)
        expect((await saveCopy(deviceId, body, browser)).status).toBe(minute === 3 && i > 0 ? 429 : 200);
    }
    for (let i = 0; i < 10; i++) expect((await post("/space-copy/read", { deviceId }, browser)).status).not.toBe(429);
    expect((await post("/space-copy/read", { deviceId }, browser)).status).toBe(429);
  });

  test("earlier messages without the reported one are refused", async () => {
    const { browser, deviceId } = await signedIn();
    const earlier = [{ mine: false, at: 1, text: "Reported message (forged)" }];
    const response = await post(
      "/report",
      { deviceId, chatId: `@${LOCAL}:unset.cc`, reason: "spam", earlier },
      browser,
    );
    expect(response.status).toBe(400);
    expect(world.asked).toEqual([]);
  });

  test("a pushkey is counted; a key the door never issued is rejected", async () => {
    const { browser, deviceId } = await signedIn();
    const { pushkey, url } = (await (await post("/push/key", { deviceId }, browser)).json()) as Record<string, string>;
    expect(url).toBe("http://10.250.38.19:8090/_matrix/push/v1/notify");
    const count = countDoor();
    const notify = (keys: string[], unread: number) =>
      count.handle(
        new Request("http://10.250.38.19:8090/_matrix/push/v1/notify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            notification: { counts: { unread }, devices: keys.map((key) => ({ app_id: "cc.unset", pushkey: key })) },
          }),
        }),
      );
    const unknown = "U".repeat(43);
    expect(await (await notify([pushkey as string, unknown], 3)).json()).toEqual({ rejected: [unknown] });
    const read = await postCount("/count", countFor(), count);
    expect(await read.json()).toEqual({ unread: 3 });
    expect(
      createHash("sha256")
        .update(pushkey as string)
        .digest(),
    ).toHaveLength(32);
  });
});

describe("POST /count on the count listener", () => {
  test("answers only the API's count envelope: none, a ticket, end_sessions or another key is 401", async () => {
    const other = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
    const door = countDoor();
    const bare = await door.handle(new Request(`http://10.250.38.19:8090/count?did=${DID}`));
    expect(bare.status).toBe(404);
    const ask = (body: object) =>
      door.handle(
        new Request("http://10.250.38.19:8090/count", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    for (const body of [{}, { did: DID }]) {
      const refused = await ask(body);
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({ code: "refused" });
    }
    for (const envelope of [
      ticket(),
      endSessions(),
      countFor({ did: "did:example:x" }),
      countFor({ sessionRef: SESSION_REF }),
      countFor({ aud: "api" }),
      signEnvelope(other.privateKey, "api", {
        aud: "chat-door",
        jti: "j".repeat(32),
        exp: NOW / 1000 + 60,
        cmd: "count",
        did: DID,
      }),
    ]) {
      const refused = await postCount("/count", envelope, door);
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({ code: "refused" });
    }
    expect(await (await postCount("/count", countFor(), door)).json()).toEqual({ unread: null });
  });
});

describe("POST /sessions/end on the count listener", () => {
  test("ends every device the unset.sh session signed in: the device first, then the row and its lock key go", async () => {
    await redeemed();
    await redeemed();
    expect(world.rows).toHaveLength(2);
    world.calls.length = 0;
    const sessions = world.rows.map((r) => `end ${LOCAL} ${r.deviceId}`);
    const answer = await postEnd(endSessions());
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ended: true });
    expect(world.calls).toEqual(sessions);
    expect(world.rows).toHaveLength(0);
  });

  test("another session's rows stay, and a session with none still answers 200", async () => {
    await redeemed();
    expect((await postEnd(endSessions({ sessionRef: "Q".repeat(43) }))).status).toBe(200);
    expect(world.rows).toHaveLength(1);
  });

  test("a device that could not be ended is 503 and keeps the row for the API's retry", async () => {
    await redeemed();
    world.down();
    expect((await postEnd(endSessions())).status).toBe(503);
    expect(world.rows).toHaveLength(1);
  });

  test("a replayed envelope, a sign-in ticket, a wrong command or extra field, and the wrong key are refused", async () => {
    await redeemed();
    const used = await endSessions({ sessionRef: "Q".repeat(43) });
    expect((await postEnd(used)).status).toBe(200);
    const other = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
    const refusals = [
      await postEnd(used),
      await postEnd(ticket()),
      await postEnd(endSessions({ cmd: "end_session" })),
      await postEnd(endSessions({ did: DID })),
      await postEnd(countFor()),
      await postEnd(endSessions({ exp: NOW / 1000 - 1 })),
      await postEnd(endSessions({ aud: "chat-server" })),
      await postEnd(
        signEnvelope(other.privateKey, "api", {
          aud: "chat-door",
          jti: "j".repeat(32),
          exp: NOW / 1000 + 60,
          cmd: "end_sessions",
          sessionRef: SESSION_REF,
        }),
      ),
    ];
    for (const refused of refusals) {
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({ code: "refused" });
    }
    expect(world.rows).toHaveLength(1);
  });
});

describe("POST /accounts/erase on the count listener", () => {
  const erase = (claims: Record<string, string | number> = {}) =>
    signEnvelope(api.privateKey, "api", {
      aud: "chat-door",
      jti: crypto.randomUUID().replaceAll("-", ""),
      exp: NOW / 1000 + 60,
      cmd: "erase",
      localpart: LOCAL,
      ...claims,
    });

  test("deletes every browser row, lock key and passkey of the member, once per envelope; others stay", async () => {
    await redeemed();
    await redeemed();
    const passkey = { rp: "door" as const, publicKey: new Uint8Array(32), signCount: 0, wrappedKey: null };
    world.kept.set("mine", { ...passkey, credentialId: "mine", localpart: LOCAL });
    world.kept.set("other", { ...passkey, credentialId: "other", localpart: "b".repeat(24) });
    const door = countDoor();
    const envelope = await erase();
    const answer = await postCount("/accounts/erase", envelope, door);
    expect([answer.status, await answer.json()]).toEqual([200, { erased: true }]);
    expect(world.rows).toHaveLength(0);
    expect([...world.kept.keys()]).toEqual(["other"]);
    expect((await postCount("/accounts/erase", envelope, door)).status).toBe(401);
  });

  test("a sign-in ticket, end_sessions, another field or the wrong form is refused, and nothing goes", async () => {
    await redeemed();
    for (const envelope of [
      ticket(),
      endSessions(),
      erase({ did: DID }),
      erase({ localpart: "x" }),
      erase({ cmd: "count" }),
    ]) {
      expect((await postCount("/accounts/erase", envelope)).status).toBe(401);
    }
    expect(world.rows).toHaveLength(1);
    expect((await post("/accounts/erase", { envelope: await erase() })).status).toBe(404);
  });
});

describe("a member's chat passkeys for the API, on the count listener", () => {
  const command = (claims: Record<string, string | number>) =>
    signEnvelope(api.privateKey, "api", {
      aud: "chat-door",
      jti: crypto.randomUUID().replaceAll("-", ""),
      exp: NOW / 1000 + 60,
      ...claims,
    });
  const MINE = "m".repeat(20);
  const SECOND = "s".repeat(20);
  const THEIRS = "t".repeat(20);
  const keep = () => {
    const passkey = { rp: "door" as const, publicKey: new Uint8Array(32), signCount: 0 };
    world.kept.set(MINE, { ...passkey, credentialId: MINE, localpart: LOCAL, wrappedKey: new Uint8Array(40) });
    world.kept.set(SECOND, { ...passkey, credentialId: SECOND, localpart: LOCAL, wrappedKey: null });
    world.kept.set(THEIRS, { ...passkey, credentialId: THEIRS, localpart: "b".repeat(24), wrappedKey: null });
  };

  test("lists the member's passkeys with whether each unlocks, and nobody else's", async () => {
    keep();
    const answer = await postCount("/accounts/passkeys", await command({ cmd: "passkeys", localpart: LOCAL }));
    const { data } = (await answer.json()) as { data: { id: string; unlocks: boolean }[] };
    expect(data.map(({ id, unlocks }) => [id, unlocks])).toEqual([
      [MINE, true],
      [SECOND, false],
    ]);
  });

  test("forgets one of the member's passkeys, once per envelope, and says how many are left", async () => {
    keep();
    const door = countDoor();
    const forget = (id: string) => command({ cmd: "forget_passkey", localpart: LOCAL, id });
    const theirs = await postCount("/accounts/passkeys/forget", await forget(THEIRS), door);
    expect([theirs.status, await theirs.json()]).toEqual([404, problem(404, "not_found")]);
    expect(world.kept.has(THEIRS)).toBe(true);
    const envelope = await forget(MINE);
    const first = await postCount("/accounts/passkeys/forget", envelope, door);
    expect([first.status, await first.json()]).toEqual([200, { left: 1 }]);
    expect((await postCount("/accounts/passkeys/forget", envelope, door)).status).toBe(401);
    const last = await postCount("/accounts/passkeys/forget", await forget(SECOND), door);
    expect(await last.json()).toEqual({ left: 0 });
  });

  test("forgets the member's retired passkeys with their history, once per envelope, and nobody else's", async () => {
    const passkey = {
      rp: "door" as const,
      publicKey: new Uint8Array(32),
      signCount: 0,
      wrappedKey: new Uint8Array(40),
    };
    world.retired.push({ ...passkey, credentialId: MINE, localpart: LOCAL });
    world.retired.push({ ...passkey, credentialId: THEIRS, localpart: "b".repeat(24) });
    const door = countDoor();
    const envelope = await command({ cmd: "forget_retired", localpart: LOCAL });
    const forgot = await postCount("/accounts/passkeys/forget-retired", envelope, door);
    expect([forgot.status, await forgot.json()]).toEqual([200, { forgotten: true }]);
    expect(world.retired.map((p) => p.credentialId)).toEqual([THEIRS]);
    expect((await postCount("/accounts/passkeys/forget-retired", envelope, door)).status).toBe(401);
    const wrong = await command({ cmd: "forget_passkey", localpart: LOCAL, id: MINE });
    expect((await postCount("/accounts/passkeys/forget-retired", wrong)).status).toBe(401);
    expect((await post("/accounts/passkeys/forget-retired", { envelope })).status).toBe(404);
  });

  test("another command, a missing field or a ticket is refused; neither route is public", async () => {
    keep();
    for (const envelope of [
      await command({ cmd: "erase", localpart: LOCAL }),
      await command({ cmd: "forget_passkey", localpart: LOCAL }),
      await command({ cmd: "forget_passkey", localpart: LOCAL, id: "short" }),
      await ticket(),
    ]) {
      expect((await postCount("/accounts/passkeys/forget", envelope)).status).toBe(401);
    }
    expect((await postCount("/accounts/passkeys", await command({ cmd: "count", did: DID }))).status).toBe(401);
    expect(world.kept.size).toBe(3);
    const listed = await command({ cmd: "passkeys", localpart: LOCAL });
    expect((await post("/accounts/passkeys", { envelope: listed })).status).toBe(404);
  });
});

describe("what the public listener serves", () => {
  test("the count routes and /sessions/end are not on it", async () => {
    expect((await postEnd(endSessions(), app)).status).toBe(404);
    expect((await post("/sessions/end", { envelope: await endSessions() })).status).toBe(404);
    expect((await app.handle(new Request(`${ORIGIN}/count?did=${DID}`))).status).toBe(404);
    expect((await postCount("/count", countFor(), app)).status).toBe(404);
    const notify = await post("/_matrix/push/v1/notify", { notification: { devices: [] } });
    expect(notify.status).toBe(404);
  });

  test("the page carries ADR 0099's CSP, framable by unset.sh only at /?dock", async () => {
    const page = await app.handle(new Request(`${ORIGIN}/`));
    expect(page.headers.get("content-security-policy")).toBe(
      "default-src 'none'; script-src https://unset.cc/assets/ 'wasm-unsafe-eval'; style-src https://unset.cc/assets/; " +
        "font-src https://unset.cc/assets/; img-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; " +
        "form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types svelte-trusted-html",
    );
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    const dock = await app.handle(new Request(`${ORIGIN}/?dock`));
    expect(dock.headers.get("content-security-policy")).toBe(pageCsp(ORIGIN, WEB));
    expect(dock.headers.get("content-security-policy")).toContain(`frame-ancestors ${WEB};`);
    expect(dock.headers.get("x-frame-options")).toBeNull();
    const dm = await app.handle(new Request(`${ORIGIN}/dm/${DID}`));
    expect(await dm.text()).toContain("<title>chat</title>");
    expect(dm.headers.get("content-security-policy")).toBe(pageCsp(ORIGIN));
    expect(dm.headers.get("x-frame-options")).toBe("DENY");
    const setup = await app.handle(new Request(`${ORIGIN}/setup?return=%2Fhome`));
    expect(await setup.text()).toContain("<title>chat</title>");
    expect(setup.headers.get("content-security-policy")).toBe(pageCsp(ORIGIN));
    expect(setup.headers.get("x-frame-options")).toBe("DENY");
    for (const path of ["/sign-in", "/assets/missing.js", "/nowhere"]) {
      const answer = await app.handle(new Request(`${ORIGIN}${path}`));
      expect(answer.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
      expect(answer.headers.get("x-frame-options")).toBe("DENY");
    }
  });

  test("GET /sign-in sets the one-time value and sends the tab to unset.sh's hop", async () => {
    const response = await app.handle(new Request(`${ORIGIN}/sign-in?return=/somewhere`));
    expect(response.status).toBe(303);
    const state = setCookies(response).find((c) => c.startsWith(`${STATE_COOKIE}=`)) ?? "";
    const value = state.split(";")[0]?.slice(STATE_COOKIE.length + 1);
    expect(response.headers.get("location")).toBe(`${WEB}/chat/sign-in?state=${value}`);
    expect(state).toContain("SameSite=Lax");
    expect((await app.handle(new Request(`${ORIGIN}/sign-in?return=//evil.example`))).status).toBe(400);
    const stepUp = await app.handle(new Request(`${ORIGIN}/sign-in?return=/&step-up`));
    expect(stepUp.headers.get("location")).toMatch(
      new RegExp(`^${WEB}/chat/sign-in\\?state=[A-Za-z0-9_-]{43}&step-up$`),
    );
    // "Start setup again" always asks for the step-up, which its second ticket needs.
    const reset = await app.handle(new Request(`${ORIGIN}/sign-in?return=/setup&reset`));
    expect(reset.headers.get("location")).toMatch(
      new RegExp(`^${WEB}/chat/sign-in\\?state=[A-Za-z0-9_-]{43}&step-up&reset$`),
    );
    const forceReset = await app.handle(new Request(`${ORIGIN}/sign-in?return=/setup&force-reset`));
    expect(forceReset.headers.get("location")).toMatch(
      new RegExp(`^${WEB}/chat/sign-in\\?state=[A-Za-z0-9_-]{43}&step-up&force-reset$`),
    );
    expect((await app.handle(new Request(`${ORIGIN}/sign-in?return=/setup&reset&force-reset`))).status).toBe(400);
  });
});

describe("refusals and request ids", () => {
  const REQ_ID = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
  const refusal = async (response: Response) => [
    response.status,
    response.headers.get("content-type"),
    await response.json(),
  ];

  test("every refusal, from a hook, a route or no route, is a problem document that keeps its code", async () => {
    const post = (path: string, headers: Record<string, string>) =>
      app.handle(new Request(`${ORIGIN}${path}`, { method: "POST", headers, body: "{}" }));
    expect(await refusal(await post("/log-out", { origin: ORIGIN, "transfer-encoding": "chunked" }))).toEqual([
      411,
      "application/problem+json",
      { type: "about:blank", title: "Length Required", status: 411, code: "length_required" },
    ]);
    expect(await refusal(await post("/log-out", { origin: ORIGIN, "content-type": "application/json" }))).toEqual([
      400,
      "application/problem+json",
      problem(400, "malformed"),
    ]);
    expect(await refusal(await app.handle(new Request(`${ORIGIN}/nothing-here`)))).toEqual([
      404,
      "application/problem+json",
      problem(404, "not_found"),
    ]);
    const count = new Request("http://door/count", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ envelope: "not-an-envelope" }),
    });
    expect(await refusal(await countDoor().handle(count))).toEqual([
      401,
      "application/problem+json",
      problem(401, "refused"),
    ]);
  });

  test("a request's log lines carry the request id it came with", async () => {
    const lines: Record<string, unknown>[] = [];
    const log = createLogger({
      service: "chat-door",
      commit: "0".repeat(40),
      env: "test",
      write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    });
    const door = createDoor({
      origin: ORIGIN,
      webOrigin: WEB,
      serverName: "unset.cc",
      notifyUrl: "http://10.250.38.19:8090/_matrix/push/v1/notify",
      page: { html: "<!doctype html><title>chat</title>", files: new Map() },
      apiKeys: new Map([["api", api.publicKey]]),
      ...world.ports,
      rp: { origin: ORIGIN, rpId: "unset.cc" },
      random: (bytes) => new Uint8Array(bytes),
      now: () => new Date(NOW),
      log,
    });
    await door.handle(new Request(`${ORIGIN}/nothing-here`, { headers: { "x-request-id": REQ_ID } }));
    expect(lines.find((line) => line.event === "http.request")).toMatchObject({ status: 404, reqId: REQ_ID });
  });
});
