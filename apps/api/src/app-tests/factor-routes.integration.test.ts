// Nothing changes a member's ways to confirm past the rule for it (docs/domains.md "Ways to confirm"). The lists below
// are the whole of what could: every route, every operation of the two ports, every Better Auth endpoint this app calls
// or answers for, and every file that names where they are stored. Each is under the rule, which is asked of the running
// API here, or is named with why it is not. Adding one of them and not saying which fails.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { internalApi } from "../app.ts";
import { startFakeSmtp } from "../libs/mail/fake-smtp.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { routeAuthz } from "../shared/http/route-guards.ts";
import { createFactorApi, FACTOR_DID, newMember } from "../wiring/test-factor-api.ts";
import { browsersOf, forgetFactors } from "../wiring/test-factor-browsers.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";
import { sampleOf } from "./test-deps/route-samples.ts";
import { authenticatorAnswer } from "./test-deps/software-authenticator.ts";

/** A mailed code does not open it for a member who has more. */
const RULE = "under the rule";

/** What each operation of the two ports does to the ways to confirm. */
const PORTS: Readonly<Record<string, string>> = {
  "passkeys.startRegistration": RULE,
  "passkeys.finishRegistration": RULE,
  "passkeys.remove": RULE,
  "passkeys.rename": "changes a name only, and takes a passkey alone",
  "passkeys.gate": "reads",
  "passkeys.stepUp": "reads",
  "passkeys.list": "reads",
  "passkeys.takeStepUp": "uses up a confirmation",
  "passkeys.takeChatReset": "uses up a confirmation",
  "passkeys.startAssertion": "confirms",
  "passkeys.finishAssertion": "confirms",
  "confirmations.startAuthenticator": RULE,
  "confirmations.finishAuthenticator": RULE,
  "confirmations.removeAuthenticator": RULE,
  "confirmations.newBackupCodes": RULE,
  "confirmations.startEmail": RULE,
  "confirmations.removeEmail": RULE,
  "confirmations.verifyEmail":
    "ends what startEmail began under the rule, and judges again by what the member has then",
  "confirmations.methods": "reads",
  "confirmations.sendCode": "confirms",
  "confirmations.confirm": "confirms",
};
const isChange = (operation: string) => PORTS[operation] === RULE || operation === "confirmations.verifyEmail";

/** The operation of `PORTS` behind each route that reaches one which changes a way to confirm. */
const ROUTES: Readonly<Record<string, string>> = {
  "DELETE /me/authenticator": "confirmations.removeAuthenticator",
  "DELETE /me/passkeys/:id": "passkeys.remove",
  "DELETE /me/security-email": "confirmations.removeEmail",
  "POST /me/authenticator-registrations": "confirmations.startAuthenticator",
  "POST /me/backup-codes": "confirmations.newBackupCodes",
  "POST /me/passkey-registrations": "passkeys.startRegistration",
  "POST /me/passkeys": "passkeys.finishRegistration",
  "POST /me/security-email-registrations": "confirmations.startEmail",
  "PUT /me/authenticator": "confirmations.finishAuthenticator",
  "PUT /me/security-email": "confirmations.verifyEmail",
};

/** Each Better Auth endpoint this app calls (`auth.api`), with where the rule stands before it. */
const ENDPOINTS: Readonly<Record<string, string>> = {
  verifyPasskeyRegistration: RULE,
  deletePasskey: RULE,
  enableTwoFactor: RULE,
  generateBackupCodes: RULE,
  verifyTOTP: "proves a started app under the rule; otherwise confirms",
  verifyBackupCode: "confirms",
  verifyPasskeyAuthentication: "confirms",
  generatePasskeyAuthenticationOptions: "confirms",
  generatePasskeyRegistrationOptions: "stores a challenge only; its answer is taken under the rule",
  updatePasskey: "changes a name only, and takes a passkey alone",
  listPasskeys: "reads",
  viewBackupCodes: "reads",
  deleteUser: "deletes the account with all it has, by the rule for that (PasskeysPort.gate or the 72 hours)",
  getSession: "a session, no way to confirm",
  listSessions: "a session, no way to confirm",
  revokeSession: "a session, no way to confirm",
  revokeOtherSessions: "a session, no way to confirm",
  atprotoSignIn: "a session, no way to confirm",
  atprotoSignUp: "a session, no way to confirm",
  atprotoEndSignIns: "a session, no way to confirm",
  atprotoReconnect: "a session, no way to confirm",
  atprotoCallback: "a session, no way to confirm",
  atprotoArrived: "a session, no way to confirm",
  atprotoSignOut: "a session, no way to confirm",
  getOAuthClientPublic: "an agent's access",
  oauth2Consent: "an agent's access",
};

/** The Better Auth paths the API answers for (modules/agents), all of them an agent's access. */
const ANSWERED = ["GET /oauth2/authorize", "POST /oauth2/revoke", "POST /oauth2/token"];

/** Each file that names where a way to confirm is stored, or its fields. */
const FILES: Readonly<Record<string, string>> = {
  "libs/auth/better-auth.ts": "declares them",
  "libs/auth/confirmations.ts": "the operations of `confirmations`",
  "libs/auth/chat-unlock.ts": "reads a passkey and moves its counter; adds and removes none",
  "libs/auth/deletion-requests.ts": "reads the address a warning goes to",
  "libs/auth/passkeys.ts":
    "reads whether the passkey that just confirmed is still there; changes them by the endpoints",
  "libs/auth/member-user.ts": "reads them for the member's export",
  "modules/account/export.ts": "the export's words",
  "modules/account/index.ts": "the export's words",
  "modules/account/model.ts": "the export's words",
};
const NAMES_STORE =
  /securityEmail|twoFactorEnabled|model: "(?:passkey|twoFactor)"|\bauth\.?"?(?:passkey|twoFactor)\b|import \{[^}]*\b(?:passkey|twoFactor)\b[^}]*\} from "@unset-sh\/db/;

const SRC = join(import.meta.dirname, "..");
/** The API's own files, without its tests and checks. */
const sources = async () => {
  const found: { file: string; text: string }[] = [];
  for await (const file of new Bun.Glob("**/*.ts").scan(SRC))
    if (!/\.(?:test|check)\.ts$|^app-tests\/|(?:^|\/)test-[^/]*\.ts$/.test(file))
      found.push({ file, text: await Bun.file(join(SRC, file)).text() });
  return found;
};

let postgres: TestPostgres;
let database: string;
let made: ReturnType<typeof createFactorApi>;
const smtp = startFakeSmtp();
const admin = (sql: string) => postgres.sql(database, sql);
const { signIn, ask, outcome, proven, addPasskey, addAuthenticator, confirmByEmail } = browsersOf(
  admin,
  async (request) => made.api.handle(request),
  smtp,
);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  made = createFactorApi({
    auth: await postgres.connectionAs(database, "backend_auth"),
    backend: await postgres.connectionAs(database, "backend"),
    smtpPort: smtp.port,
    webOrigin: WEB_ORIGIN,
  });
  await newMember(admin);
});
beforeEach(() => forgetFactors(admin));
afterAll(async () => {
  await made?.close();
  await postgres?.stop();
  smtp.stop();
});

const operations = () => [
  ...Object.keys(made.passkeys).map((name) => `passkeys.${name}`),
  ...Object.keys(made.confirmations).map((name) => `confirmations.${name}`),
];

/** The API with ports that only say which of their operations a request reached; the others fail the request. */
function listening() {
  const reached = new Set<string>();
  const port = (name: string) =>
    Object.fromEntries(
      operations()
        .filter((operation) => operation.startsWith(`${name}.`))
        .map((operation) => [
          operation.slice(name.length + 1),
          () => {
            reached.add(operation);
            throw new Error("reached");
          },
        ]),
    ) as never;
  const api = internalApi(
    testDeps({
      sessions: { current: async () => ({ did: FACTOR_DID, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" as const },
      profiles: { get: async () => ({ ok: false, reason: "pds_unreachable" }) },
      passkeys: port("passkeys"),
      confirmations: port("confirmations"),
    }),
  );
  return { api, reached };
}

describe("what may change a way to confirm", () => {
  test("every operation of the two ports is named", () => {
    expect(operations().sort()).toEqual(Object.keys(PORTS).sort());
  });

  test("every route that reaches one which changes a way is named", async () => {
    const found: Record<string, string> = {};
    for (const route of Object.keys(routeAuthz(listening().api))) {
      const { api, reached } = listening();
      const { path, init } = sampleOf(route);
      const headers = new Headers(init.headers);
      headers.set("authorization", "Bearer x");
      await api.handle(new Request(`http://backend${path}`, { ...init, headers }));
      for (const operation of [...reached].filter(isChange)) found[route] = operation;
    }
    expect(found).toEqual({ ...ROUTES });
  });

  test("the routes above are the only callers of those operations", async () => {
    const changing = Object.keys(PORTS)
      .filter(isChange)
      .map((operation) => String(operation.split(".")[1]));
    const calls = new RegExp(`\\b(?:passkeys|confirmations)\\??\\.(?:${changing.join("|")})\\b`);
    const callers = (await sources()).filter(({ text }) => calls.test(text)).map(({ file }) => file);
    expect(callers.sort()).toEqual(["modules/security/confirmation/index.ts", "modules/security/passkey/index.ts"]);
  });

  test("every Better Auth endpoint the API calls is named", async () => {
    const called = new Set<string>();
    for (const { file, text } of await sources()) {
      for (const [, name = ""] of text.matchAll(/\bauth\.api\s*\.(\w+)/g)) called.add(name);
      // Another way to the endpoints would hide them from the line above.
      expect([file, /\bauth\.api(?!\s*\.\w|`|\.\*)|\{[^}]*\bapi\b[^}]*\} = auth\b/.test(text)]).toEqual([file, false]);
    }
    expect([...called].sort()).toEqual(Object.keys(ENDPOINTS).sort());
  });

  test("no other Better Auth endpoint answers at the API", async () => {
    const known = new Set(Object.keys(routeAuthz(made.api)));
    const answered: string[] = [];
    let asked = 0;
    for (const endpoint of Object.values(made.auth.api) as {
      path?: string;
      options?: { method?: string | string[] };
    }[]) {
      if (endpoint.path === undefined) continue;
      for (const method of [endpoint.options?.method ?? "GET"].flat()) {
        asked += 1;
        const at = `/api/auth${endpoint.path}`;
        const { status } = await made.api.handle(new Request(`http://backend${at}`, { method }));
        if (status !== 404 || known.has(`${method} ${at}`)) answered.push(`${method} ${endpoint.path}`);
      }
    }
    expect(asked).toBeGreaterThan(50);
    expect([...new Set(answered)].sort()).toEqual(ANSWERED);
    const handlers = (await sources()).filter(({ text }) => /\bauth\.handler\(/.test(text)).map(({ file }) => file);
    expect(handlers).toEqual(["libs/auth/agents.ts"]);
  });

  test("every file that names where they are stored is named", async () => {
    const files = (await sources()).filter(({ text }) => NAMES_STORE.test(text)).map(({ file }) => file);
    expect(files.sort()).toEqual(Object.keys(FILES).sort());
  });
});

test("with a passkey or an app, a mailed code opens none of the routes, and each leaves all as it was", async () => {
  const everything = () =>
    admin(`SELECT (SELECT json_agg(p ORDER BY id) FROM auth.passkey p), (SELECT json_agg(t) FROM auth."twoFactor" t),
      (SELECT json_agg(json_build_array("securityEmail", "securityEmailVerifiedAt")) FROM auth."user")`);
  for (const add of [addPasskey, addAuthenticator] as const) {
    await forgetFactors(admin);
    const browser = await signIn();
    await add(browser);
    await proven("member@x.example");
    await confirmByEmail(browser);
    const id = await admin("SELECT coalesce((SELECT id::text FROM auth.passkey), gen_random_uuid()::text)");
    const before = await everything();
    // An answer of the right shape: one that is not is refused before the rule is asked.
    const passkey = await authenticatorAnswer({ challenge: "c", rp: { id: "127.0.0.1" } });
    for (const [route, operation] of Object.entries(ROUTES)) {
      const { path, init } = sampleOf(route.replace(":id", id));
      const sent = operation === "passkeys.finishRegistration" ? { ceremony: "c", response: passkey } : undefined;
      const answer = await outcome(
        browser,
        String(init.method),
        path,
        sent ?? (init.body === undefined ? undefined : JSON.parse(String(init.body))),
      );
      // With an app alone there is no passkey to remove; an address that was never asked for has no code to prove it.
      const expected =
        operation === "confirmations.verifyEmail"
          ? [400, "code_expired"]
          : operation === "passkeys.remove" && add === addAuthenticator
            ? [404, "not_found"]
            : [403, "strong_confirmation_required"];
      expect([route, answer]).toEqual([route, expected]);
    }
    expect(await everything()).toBe(before);
    expect((await ask(browser, "GET", "/me/confirmation-methods")).status).toBe(200);
  }
});
