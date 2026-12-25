// The private export's address on the built server, with a stand-in API that keeps one confirmation and gives one
// export for it. With no build this file fails, it never skips.
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { naming } from "#lib/shell/opened-for.ts";
import { type ApiAnswer, json, ORIGIN, problem, startApi, startWeb } from "../../../../../test/built-web.ts";

const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const TOKENS: Record<string, string> = {
  [`${"a".repeat(32)}.${"s".repeat(43)}=`]: ADA,
  [`${"b".repeat(32)}.${"s".repeat(43)}=`]: BEN,
};
const cookieOf = (did: string) => `__Host-sid=${Object.keys(TOKENS).find((token) => TOKENS[token] === did) ?? ""}`;
const EXPORT = "/settings/account/export";
const HELD = {
  account: { did: ADA },
  signIns: [{ browser: "Firefox på Linux", address: "192.0.2.7" }],
};

let confirmations = 0;
/** Every call to the API about the export, in order. */
let asked: string[] = [];
const once = (): ApiAnswer | Promise<ApiAnswer> =>
  confirmations-- > 0 ? json(HELD) : problem(403, "passkey_required");
let exporting = once;
let api: Awaited<ReturnType<typeof startApi>>;
let web: Awaited<ReturnType<typeof startWeb>>;

beforeAll(async () => {
  api = await startApi(({ method, path, token }) => {
    if (path === "/me/export") {
      asked.push(method);
      return exporting();
    }
    const did = TOKENS[token ?? ""];
    if (path !== "/me/session") return problem(503, "authorization_unavailable");
    if (did === undefined) return problem(401, "no_session");
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    return json({ did, expiresAt, email: "confirmed", legal: AGREED_VERSIONS });
  });
  // The other pages' limit at its shortest: an export has its own.
  web = await startWeb({ BACKEND_URL: api.url, REQUEST_DEADLINE_MS: "5000" });
}, 30_000);
afterAll(async () => {
  await web.stop();
  api.stop();
});
beforeEach(() => {
  confirmations = 1;
  asked = [];
  exporting = once;
});

/** The form a window drawn for `window` sends, in a browser signed in as `member`, or as nobody. */
const submit = (member: string | null, window = member, headers: Record<string, string> = {}) =>
  web.call(naming(EXPORT, window), {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/x-www-form-urlencoded",
      "content-length": "0",
      ...(member === null ? {} : { cookie: cookieOf(member) }),
      ...headers,
    },
  });
const refusedAs = (code: string) => `/settings/account?export_error=${code}#your-data`;

test("a member's own form gets everything as a dated file no cache keeps", async () => {
  const { status, headers, bytes } = await submit(ADA);
  expect(status).toBe(200);
  expect(headers["content-type"]).toBe("application/json; charset=utf-8");
  expect(headers["content-disposition"]).toMatch(/^attachment; filename="unset-data-\d{4}-\d\d-\d\d\.json"$/);
  expect(headers["cache-control"]).toBe("private, no-store");
  // Exactly this, with no indentation: around nested values it would outweigh the data many times over.
  expect(bytes.toString("utf8")).toBe(JSON.stringify(HELD));
});

test("an export that takes longer than a page may still arrives", async () => {
  exporting = async () => {
    await new Promise((done) => setTimeout(done, 6_000));
    return json(HELD);
  };
  expect((await submit(ADA)).bytes.toString("utf8")).toBe(JSON.stringify(HELD));
}, 15_000);

test.each(["GET", "HEAD"])("%s asks the API for nothing and leaves the confirmation", async (method) => {
  for (const address of [EXPORT, naming(EXPORT, ADA)]) {
    const { status, headers } = await web.call(address, {
      method,
      headers: { cookie: cookieOf(ADA) },
    });
    expect([status, headers["content-disposition"], asked]).toEqual([405, undefined, []]);
  }
  expect((await submit(ADA)).status).toBe(200);
});

test("two submits at once get one file between them, and neither is sent twice", async () => {
  const answers = await Promise.all([submit(ADA), submit(ADA)]);
  expect(answers.map(({ status }) => status).sort()).toEqual([200, 303]);
  expect(answers.find(({ status }) => status === 303)?.headers.location).toBe(refusedAs("export.passkey_required"));
  expect(asked).toEqual(["POST", "POST"]);
});

test("a window of another account, another site's form and a visitor's get nothing and ask for nothing", async () => {
  const stale = await submit(BEN, ADA);
  expect([stale.status, stale.headers["content-disposition"]]).toEqual([409, undefined]);
  expect(stale.body).toContain("This browser is signed in to another account now");
  expect((await submit(ADA, ADA, { origin: "https://evil.example" })).status).toBe(403);
  const visitor = await submit(null, ADA);
  expect([visitor.status, visitor.headers.location]).toEqual([303, "/login"]);
  expect(asked).toEqual([]);
});

test.each([
  ["an old sign-in", () => problem(403, "sign_in_again"), "export.sign_in_again"],
  ["no fresh confirmation", () => problem(403, "passkey_required"), "export.passkey_required"],
  ["a member who may not", () => problem(403, "forbidden"), "export.forbidden"],
  ["an API that gathers as many as it can", () => problem(503, "busy"), "export.unavailable"],
  ["a store that is away", () => problem(503, "failed"), "export.unavailable"],
  ["an answer nobody planned", () => json({ odd: true }, 500), "export.unavailable"],
  ["an answer that is lost", () => Promise.reject(new Error("hung up")), "export.unavailable"],
])("%s goes back to Your data to say so, never as a file, and is asked once", async (_what, refuse, code) => {
  exporting = refuse;
  const { status, headers, body } = await submit(ADA);
  expect([status, headers.location, headers["content-disposition"], body]).toEqual([
    303,
    refusedAs(code),
    undefined,
    "",
  ]);
  expect(asked).toEqual(["POST"]);
});

test("the page a refusal comes back to says what to do, and opening it again starts nothing", async () => {
  const open = (code: string) =>
    web.call(`/settings/account?export_error=${code}`, { headers: { cookie: cookieOf(ADA) } });
  for (let times = 0; times < 2; times += 1) {
    expect((await open("export.passkey_required")).body).toContain("Confirm it's you, then download your data again.");
    const old = (await open("export.sign_in_again")).body;
    expect(old).toContain("To download your data, unset needs a fresh sign-in.");
    expect(old).toContain('name="next" value="/settings/account"');
  }
  const both = (await open("export.passkey_required&export_error=export.sign_in_again")).body;
  expect(both).toContain("Download your unset data");
  expect(both).not.toContain("Confirm it's you, then download your data again.");
  expect(both).not.toContain("To download your data, unset needs a fresh sign-in.");
  expect(asked).toEqual([]);
});

test("a session that ends on the way goes to sign in, and its cookie goes", async () => {
  exporting = () => problem(401, "no_session");
  const { status, headers } = await submit(ADA);
  expect([status, headers.location]).toEqual([303, "/login?error=login.session_ended"]);
  expect(headers["set-cookie"]?.join()).toMatch(/__Host-sid=;.*Max-Age=0/);
});
