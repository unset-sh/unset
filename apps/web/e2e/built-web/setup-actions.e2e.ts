// The forms Setup shares with Settings, as the built server answers them: which actions each page has, the passkey
// registration's cookie, spent by the first answer, and where a saved profile leads.
import { expect, test } from "@playwright/test";
import { type ApiCall, json, ORIGIN, problem, startApi, startWeb } from "../../src/test/built-web.ts";
import { ADA } from "./members.ts";
import { LEGAL } from "./site.ts";

/** A member of each test's own, since writes are limited per member. */
let did = "";
const SESSION = `${"s".repeat(32)}.${"s".repeat(43)}=`;
const CID = "bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
const REGISTRATION = { ceremony: "ceremony-1", options: { challenge: "x" } };
const PASSKEY = { id: "added", name: "Passkey", provider: null, synced: false, createdAt: "2026-12-14T10:00:00.000Z" };

const asked: ApiCall[] = [];
/** Whether the API answers a read of the profile. */
let profileRead = true;
let api: Awaited<ReturnType<typeof startApi>>;
let web: Awaited<ReturnType<typeof startWeb>>;
test.beforeAll(async () => {
  api = await startApi((call) => {
    const { method, path } = call;
    if (path === "/me/session")
      return json({
        did,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        email: "confirmed",
        legal: LEGAL,
      });
    if (method !== "GET") asked.push(call);
    if (path === "/me/passkey-registrations") return json(REGISTRATION, 201);
    if (path === "/me/passkeys" && method === "POST") return json(PASSKEY, 201);
    if (path === "/me/profile")
      return method === "GET" && !profileRead
        ? { status: 502, body: "no answer" }
        : json({ ...ADA, did, description: "", cid: CID });
    return problem(503, "authorization_unavailable");
  });
  web = await startWeb({ BACKEND_URL: api.url });
});
test.afterAll(async () => {
  await web?.stop();
  api?.stop();
});
let tests = 0;
test.beforeEach(() => {
  did = `did:plc:${String.fromCharCode(97 + (tests += 1)).repeat(24)}`;
  asked.length = 0;
  profileRead = true;
});

/** Posts a form as the page's script does (its answer is JSON), or as a browser without script. */
async function post(path: string, fields: Record<string, string> = {}, { cookie = "", script = true } = {}) {
  // The page's member, as src/lib/shell/opened-for.ts `naming` puts it in the address.
  const answer = await web.call(`${path}${path.includes("?/") ? "=" : "?member="}${encodeURIComponent(did)}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      cookie: `__Host-sid=${encodeURIComponent(SESSION)}${cookie && `; ${cookie}`}`,
      "content-type": "application/x-www-form-urlencoded",
      ...(script ? { accept: "application/json", "x-sveltekit-action": "true" } : {}),
    },
    body: new URLSearchParams(fields).toString(),
  });
  return { ...answer, said: script ? (JSON.parse(answer.body) as { type: string; status: number }) : null };
}

const CONFIRMING = ["passkeyOptions", "passkeyCheck", "confirmCodeSend", "codeCheck"];
const METHODS = ["authStart", "authFinish", "authRemove", "backupNew", "emailStart", "emailVerify", "emailRemove"];
const MANAGING = ["rename", "remove", "removeChat", "end", "endOthers", "disconnect"];
const NAMED = [...CONFIRMING, ...METHODS, "start", "add", ...MANAGING];
for (const [path, has] of [
  ["/settings/security", NAMED],
  ["/setup/passkey", ["start", "add"]],
  ["/settings/profile", ["default"]],
  ["/setup/profile", ["default"]],
] as const) {
  test(`${path} answers its own actions and no other`, async () => {
    const answered: string[] = [];
    for (const name of [...NAMED, "default"]) {
      const { status } = await post(name === "default" ? path : `${path}?/${name}`);
      expect(status, name).not.toBe(429);
      if (status !== 404) answered.push(name);
    }
    expect(answered).toEqual(has);
  });
}

for (const path of ["/settings/security", "/setup/passkey"]) {
  test(`${path} adds a passkey with the cookie its start gave, once`, async () => {
    const started = await post(`${path}?/start`);
    expect(started.said).toMatchObject({ type: "success", status: 200 });
    // The ceremony is in the cookie alone.
    expect(started.body).not.toContain(REGISTRATION.ceremony);
    const [given = ""] = (started.headers["set-cookie"] ?? []).filter((each) => each.startsWith("__Host-passkey="));
    expect(given).toMatch(/^__Host-passkey=ceremony-1; Max-Age=300; Path=\/; HttpOnly; Secure; SameSite=Strict$/i);
    const cookie = given.split(";")[0] ?? "";

    const long = await post(`${path}?/add`, { response: "{}", name: "x".repeat(65) }, { cookie });
    expect(long.said).toMatchObject({ type: "failure", status: 400 });
    const list = await post(`${path}?/add`, { response: "[]" }, { cookie });
    expect(list.said).toMatchObject({ type: "failure", status: 400 });
    const added = await post(`${path}?/add`, { response: '{"id":"x"}', name: " " }, { cookie });
    expect(added.said).toMatchObject({ type: "success", status: 200 });
    for (const answer of [long, list, added])
      expect(answer.headers["set-cookie"]?.join()).toMatch(/__Host-passkey=; Max-Age=0/i);
    const late = await post(`${path}?/add`, { response: '{"id":"x"}' });
    expect(late.said).toMatchObject({ type: "failure", status: 400 });
    expect(asked.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /me/passkey-registrations",
      "POST /me/passkeys",
    ]);
    expect(JSON.parse(asked[1]?.body.toString() ?? "")).toEqual({ ceremony: "ceremony-1", response: { id: "x" } });
  });
}

test("a saved profile stays in Settings and goes on to privacy in Setup, which needs a name", async () => {
  const fields = { displayName: "Bea", displayNameWas: "Ada", cidWas: CID };
  expect((await post("/settings/profile", fields)).said).toMatchObject({ type: "success", status: 200 });
  expect((await post("/setup/profile", fields)).said).toMatchObject({
    type: "redirect",
    status: 303,
    location: "/setup/privacy",
  });
  const none = { ...fields, displayName: "" };
  expect((await post("/settings/profile", none)).said).toMatchObject({ type: "success", status: 200 });
  expect(asked).toHaveLength(3);
  expect((await post("/setup/profile", none)).said).toMatchObject({ type: "failure", status: 400 });
  expect(asked).toHaveLength(3);
});

for (const path of ["/settings/profile", "/setup/profile"]) {
  test(`${path} keeps the draft when the profile cannot be read after a refused save`, async () => {
    const fields = { displayName: "x".repeat(700), displayNameWas: "Ada", description: "My draft", cidWas: CID };
    profileRead = false;
    const answer = await post(path, fields, { script: false });
    expect(answer.status).toBe(400);
    expect(answer.body).toContain("My draft");
    expect(asked).toHaveLength(0);
    // With no draft to keep, the page itself says it is unavailable.
    const cookie = `__Host-sid=${encodeURIComponent(SESSION)}`;
    expect((await web.call(path, { headers: { cookie } })).status).toBe(503);
  });
}
