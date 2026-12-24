// Email codes through the internal API, against the migrated database, Better Auth, the real mailer and a mail server
// that keeps what it is given: which addresses get a code, what the server is told, how many one inbox can get, how long
// a code counts, and what is left when the mail server refuses or never answers.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import type { Did } from "../shared/identity/index.ts";
import { confirmedBy, stepUpKey } from "../libs/auth/better-auth.ts";
import { createCodeAttempts } from "../libs/auth/code-attempts.ts";
import { createConfirmations } from "../libs/auth/confirmations.ts";
import { createAuth, createAuthDatabase } from "../libs/auth/index.ts";
import type { Grant } from "../libs/atproto/oauth/grant.ts";
import { startFakeSmtp } from "../libs/mail/fake-smtp.ts";
import { createSmtpMailer } from "../libs/mail/index.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createLogger } from "../shared/log/index.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "./test-deps/index.ts";
import { silent } from "../libs/postgres/test-log.ts";

const SECRET = "s".repeat(48);
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

let postgres: TestPostgres;
let database: string;
const closers: (() => Promise<void>)[] = [];
type Api = ReturnType<typeof internalApi>;
/** Two processes on one database: a request goes to the first unless a test says otherwise. */
let api: Api;
let replica: Api;
let userId: string;
const smtp = startFakeSmtp();
const admin = (sql: string) => postgres.sql(database, sql);

async function startApi(): Promise<Api> {
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
  const locks = await postgres.connectAs(database, "backend");
  closers.push(authDatabase.close, () => locks.close());
  const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
  const auth = createAuth({
    database: authDatabase,
    secret: new Secret(SECRET),
    webOrigin: "http://127.0.0.1:5173",
    grant: {} as Grant,
    erase: async () => undefined,
    returned: async () => undefined,
    deleting: async () => false,
    clientMetadataFetch: async () => new Response(null, { status: 404 }),
    log,
  });
  const mailer = createSmtpMailer({
    server: { host: "127.0.0.1", port: smtp.port, tls: "none" },
    from: "Unset <noreply@unset.example>",
    timeoutMs: 5_000,
  });
  return internalApi(
    testDeps({
      sessions: { current: async () => ({ did: DID, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" as const },
      confirmations: createConfirmations(auth, mailer, createCodeAttempts(authDatabase), {
        alone: (member, work) =>
          withAdvisoryLock({ pool: locks, log }, LockNamespace.confirmationMethods, member, work),
        tell: async () => undefined,
      }),
    }),
  );
}

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  api = await startApi();
  replica = await startApi();
  await admin(
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${DID}', 's1.k1.x', 'k1', now())`,
  );
  userId = await admin(
    `INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('m', '${createHash("sha256").update(DID).digest("hex")}@did.invalid', false) RETURNING id`,
  );
  await admin(`INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
    VALUES ('${DID}', 'atproto', '${userId}', now())`);
});

beforeEach(async () => {
  smtp.deliveries.length = 0;
  smtp.does("take");
  await admin("DELETE FROM auth.verification");
  await admin("DELETE FROM auth.passkey");
  await admin(`UPDATE auth."user" SET "securityEmail" = NULL, "securityEmailVerifiedAt" = NULL`);
});

afterAll(async () => {
  for (const close of closers) await close();
  await postgres?.stop();
  smtp.stop();
});

/** A browser of the member's that signed in just now: its session's token. */
async function signIn(): Promise<string> {
  const token = randomUUID();
  await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did, arrived)
    VALUES (now() + interval '1 day', '${token}', now(), '${userId}', '${DID}', true)`);
  return token;
}
/** Asks as the member, from `browser` or else each time from a browser that signed in just now, so only the day's limit can refuse. */
async function ask(method: string, path: string, body?: unknown, browser?: string, to = api) {
  const token = browser ?? (await signIn());
  const response = await to.handle(
    new Request(`http://backend${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}.${createHmac("sha256", SECRET).update(token).digest("base64")}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  const text = await response.text();
  const code = text === "" ? undefined : (JSON.parse(text) as { code?: string }).code;
  return { status: response.status, ...(code === undefined ? {} : { code }) };
}
const proven = (email: string) =>
  admin(`UPDATE auth."user" SET "securityEmail" = '${email}', "securityEmailVerifiedAt" = now()`);
const lastCode = () => /security code is ([0-9]{6})/.exec(smtp.deliveries.at(-1)?.message ?? "")?.[1] ?? "none";
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
const start = (email: string) => ask("POST", "/me/security-email-registrations", { email });
const recipients = () => smtp.deliveries.flatMap((delivery) => delivery.recipients);

describe("POST /me/security-email-registrations", () => {
  test.each([
    ["a name before the address", "a<victim@x.example>"],
    ["an address in brackets", "<victim@x.example>"],
    ["a comment", "(c)victim@x.example"],
    ["a comment in the domain", "victim@x.example(c)"],
    ["a group", "g:victim@x.example;"],
    ["a second address", "victim@x.example,other.example"],
    ["a quoted name", '"victim"@x.example'],
    ["a backslash", "vic\\tim@x.example"],
    ["an address literal", "victim@[192.0.2.1].example"],
    ["two addresses", "victim@x.example@y.example"],
    ["a space", "vic tim@x.example"],
    ["a line break", "victim@x.example\r\nBcc:other@y.example"],
    ["a dot after the domain", "victim@x.example."],
    ["an empty label", "victim@x..example"],
    ["a full-width dot", "victim@x.example\uff0e"],
    ["an ideographic full stop", "victim@mail\u3002x.example"],
  ])("%s is refused and mails nobody", async (_what, email) => {
    expect(await start(email)).toEqual({ status: 422, code: "invalid_request" });
    expect(smtp.deliveries).toEqual([]);
  });

  test.each([
    ["an ordinary address", "member@x.example", "member@x.example"],
    ["a plus sign", "member+unset@x.example", "member+unset@x.example"],
    ["capital letters", "Member.Name@X.Example", "Member.Name@x.example"],
    ["the signs RFC 5322 allows", "o'neil_a-b/c=d!e%f@x.example", "o'neil_a-b/c=d!e%f@x.example"],
    ["a long domain", `m@${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.example`, undefined],
    ["a domain in another script", "member@b\u00fccher.example", "member@xn--bcher-kva.example"],
  ])("%s gets its code", async (_what, email, delivered) => {
    expect(await start(email)).toEqual({ status: 204 });
    expect(recipients()).toEqual([delivered ?? email]);
    expect(smtp.deliveries[0]?.message).toContain("Your unset security code is ");
  });

  test.each([
    [
      "letter case",
      ["victim@x.example", "Victim@x.example", "VICTIM@X.EXAMPLE", "victim@X.example", "vIctim@x.example"],
      "victim@x.Example",
    ],
    [
      "dots and tags at Gmail",
      [
        "victim@gmail.com",
        "v.ictim@gmail.com",
        "victim+a@gmail.com",
        "victim@googlemail.com",
        "Vic.Tim+b@googlemail.com",
      ],
      "victim+c@gmail.com",
    ],
    [
      "forms of one domain",
      [
        "victim@b\u00fccher.example",
        "victim@B\u00dcCHER.example",
        "victim@xn--bcher-kva.example",
        "victim@bu\u0308cher.example",
        "victim@b\u00fc\u00adcher.example",
      ],
      "victim@XN--BCHER-KVA.example",
    ],
    [
      "full-width letters",
      [
        "victim@x.example",
        "victim@\uff58.example",
        "victim@\uff38.example",
        "victim@x.\uff45xample",
        "\uff56ictim@x.example",
      ],
      "victim@x.exampl\uff45",
    ],
    [
      "an invisible last label",
      ["victim@x.example", "victim@x.example.\u00ad", "victim@x.example", "victim@x.example", "victim@x.example"],
      "victim@x.example.\u00ad",
    ],
  ])("one inbox gets five codes a day whatever its spelling: %s", async (_what, spellings, sixth) => {
    for (const spelling of spellings) expect(await start(spelling), spelling).toEqual({ status: 204 });
    expect(await start(sixth)).toEqual({ status: 429, code: "daily_limit" });
    expect(smtp.deliveries).toHaveLength(5);
  });

  test("another inbox still gets its code after one had five", async () => {
    for (let sent = 0; sent < 5; sent++) await start("victim@x.example");
    expect(await start("victim@y.example")).toEqual({ status: 204 });
  });
});

describe("POST /me/confirmation-codes", () => {
  test("a kept address that is no plain address is never written to", async () => {
    await admin(`UPDATE auth."user" SET "securityEmail" = 'a<victim@x.example>', "securityEmailVerifiedAt" = now()`);
    expect(await ask("POST", "/me/confirmation-codes")).toEqual({ status: 503, code: "mail_failed" });
    expect(smtp.deliveries).toEqual([]);
  });
});

describe("a code to confirm with", () => {
  const send = (browser: string) => ask("POST", "/me/confirmation-codes", undefined, browser);
  const confirm = (browser: string, code: string) =>
    ask("POST", "/me/confirmations", { method: "email", code }, browser);

  test("confirms once, and only in the browser that asked for it", async () => {
    await proven("member@x.example");
    const [one, other] = [await signIn(), await signIn()];
    expect(await send(one)).toEqual({ status: 204 });
    expect(await confirm(other, lastCode())).toEqual({ status: 400, code: "code_expired" });
    expect(await confirm(one, lastCode())).toEqual({ status: 204 });
    expect(await confirm(one, lastCode())).toEqual({ status: 400, code: "code_expired" });
  });

  test("is refused after ten minutes", async () => {
    await proven("member@x.example");
    const browser = await signIn();
    await send(browser);
    await admin(`UPDATE auth.verification SET "expiresAt" = "expiresAt" - interval '10 minutes'`);
    expect(await confirm(browser, lastCode())).toEqual({ status: 400, code: "code_expired" });
  });

  test("is refused, right or not, after five wrong tries", async () => {
    await proven("member@x.example");
    const browser = await signIn();
    await send(browser);
    for (let tries = 0; tries < 5; tries += 1)
      expect(await confirm(browser, wrong(lastCode()))).toEqual({ status: 400, code: "code_refused" });
    expect(await confirm(browser, lastCode())).toEqual({ status: 400, code: "code_expired" });
  });

  test("still confirms after four wrong tries", async () => {
    await proven("member@x.example");
    const browser = await signIn();
    await send(browser);
    for (let tries = 0; tries < 4; tries += 1) await confirm(browser, wrong(lastCode()));
    expect(await confirm(browser, lastCode())).toEqual({ status: 204 });
  });

  test("sent to an address the member has since replaced or removed no longer confirms", async () => {
    await proven("old@x.example");
    const browser = await signIn();
    await send(browser);
    await proven("new@x.example");
    expect(await confirm(browser, lastCode())).toEqual({ status: 400, code: "code_expired" });
    await admin("DELETE FROM auth.verification");
    await send(browser);
    await admin(`UPDATE auth."user" SET "securityEmail" = NULL, "securityEmailVerifiedAt" = NULL`);
    expect(await confirm(browser, lastCode())).toEqual({ status: 403, code: "method_missing" });
  });

  test("a mail server that refuses is said to have, and costs the address none of its five", async () => {
    for (const way of ["refuse_recipient", "refuse_message"] as const) {
      smtp.does(way);
      for (let sends = 0; sends < 6; sends += 1)
        expect(await start("member@x.example")).toEqual({ status: 503, code: "mail_failed" });
    }
    expect(smtp.deliveries).toEqual([]);
    smtp.does("take");
    expect(await start("member@x.example")).toEqual({ status: 204 });
  });

  test("a mail server whose answer is lost may have sent it: the code works, and it counts as one of the browser's five", async () => {
    await proven("member@x.example");
    smtp.does("lose_answer");
    const browser = await signIn();
    expect(await send(browser)).toEqual({ status: 503, code: "mail_failed" });
    expect(await confirm(browser, lastCode())).toEqual({ status: 204 });
    for (let sends = 1; sends < 5; sends += 1) {
      await admin("DELETE FROM auth.verification WHERE identifier LIKE 'email-code:%'");
      await send(browser);
    }
    await admin("DELETE FROM auth.verification WHERE identifier LIKE 'email-code:%'");
    expect(await send(browser)).toEqual({ status: 429, code: "daily_limit" });
    expect(smtp.deliveries).toHaveLength(5);
  });
});

/** Up to fifteen requests each, one after another: past the default 5 s on a machine at many times its load. */
const FORCED_MS = 30_000;

/** The key no code of ours locks: a write the trigger below catches waits for it. */
const HELD = 7_301;

/**
 * Two requests to two processes in a forced order: `first` runs until it makes the write `at` names, and waits there; `second` starts,
 * and once it has answered or waits too, the write goes on, dated then, as from a process that stood still just before
 * it (of two rows under one key Better Auth reads the one dated last). Answers both, and which of them answered first.
 */
async function overlapping(
  at: { readonly table: "user" | "verification"; readonly when: string },
  first: () => ReturnType<typeof ask>,
  second: (to: Api) => ReturnType<typeof ask>,
) {
  await admin(`CREATE OR REPLACE FUNCTION public.hold_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
    PERFORM pg_advisory_xact_lock(${HELD});
    ${at.table === "verification" ? `NEW."createdAt" := clock_timestamp();` : ""}
    RETURN NEW; END $$`);
  await admin(`CREATE TRIGGER hold_write BEFORE INSERT OR UPDATE ON auth."${at.table}"
    FOR EACH ROW WHEN (${at.when}) EXECUTE FUNCTION public.hold_write()`);
  const order: string[] = [];
  const holder = await postgres.connectAs(database, "backend");
  try {
    const { one, two } = await holder.begin(async (tx) => {
      const waiting = async (requests: number, answered: () => boolean) => {
        while (
          !answered() &&
          (
            await tx<{ pid: number }[]>`
            SELECT pid FROM pg_locks WHERE NOT granted AND pid IN
              (SELECT pid FROM pg_locks WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database()))`
          ).length < requests
        );
      };
      await tx`SELECT pg_advisory_xact_lock(${HELD})`;
      const one = first().finally(() => order.push("first"));
      await waiting(1, () => order.length > 0);
      const two = second(replica).finally(() => order.push("second"));
      await waiting(2, () => order.length > 0);
      return { one, two };
    });
    return { first: await one, second: await two, order };
  } finally {
    await holder.close();
    await admin(`DROP TRIGGER hold_write ON auth."${at.table}"`);
  }
}

describe("a code and a change of address at the same moment", () => {
  const confirm = (browser: string, to?: Api) =>
    ask("POST", "/me/confirmations", { method: "email", code: lastCode() }, browser, to);
  /** A browser that confirmed with a passkey just now, so it may change the address. */
  async function mayChange() {
    const browser = await signIn();
    const id = await admin(`SELECT id FROM auth."session" WHERE token = '${browser}'`);
    const passkey = randomUUID();
    await admin(`INSERT INTO auth.passkey (id, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp")
      VALUES ('${passkey}', 'k', '${userId}', '${passkey}', 0, 'singleDevice', false)`);
    await admin(`INSERT INTO auth.verification (identifier, value, "expiresAt")
      VALUES ('${stepUpKey(id)}', '${confirmedBy(userId, { method: "passkey", id: passkey })}', now() + interval '5 minutes')`);
    return browser;
  }
  /** Each way the address changes, ready to run, beside a browser that holds a code sent to the address before. */
  async function changing(how: "removed" | "replaced") {
    await proven("old@x.example");
    const [holder, changer] = [await signIn(), await mayChange()];
    if (how === "removed") {
      await ask("POST", "/me/confirmation-codes", undefined, holder);
      return { holder, change: (to?: Api) => ask("DELETE", "/me/security-email", undefined, changer, to) };
    }
    expect(await ask("POST", "/me/security-email-registrations", { email: "new@x.example" }, changer)).toEqual({
      status: 204,
    });
    const code = lastCode();
    await ask("POST", "/me/confirmation-codes", undefined, holder);
    return { holder, change: (to?: Api) => ask("PUT", "/me/security-email", { code }, changer, to) };
  }

  test.each([
    ["removed", { status: 403, code: "method_missing" }],
    ["replaced", { status: 400, code: "code_expired" }],
  ] as const)(
    "an address being %s confirms nothing more",
    async (how, refused) => {
      const { holder, change } = await changing(how);
      const result = await overlapping({ table: "user", when: "true" }, change, (to) => confirm(holder, to));
      expect(result).toEqual({ first: { status: 204 }, second: refused, order: ["first", "second"] });
    },
    FORCED_MS,
  );

  test.each(["removed", "replaced"] as const)(
    "an address is %s only once a code already taken has confirmed",
    async (how) => {
      const { holder, change } = await changing(how);
      const result = await overlapping(
        { table: "verification", when: "NEW.identifier LIKE 'passkey-step-up:%'" },
        () => confirm(holder),
        change,
      );
      expect(result).toEqual({ first: { status: 204 }, second: { status: 204 }, order: ["first", "second"] });
    },
  );
});

describe("a wrong try and a new code at the same moment", () => {
  const send = (browser: string, to?: Api) => ask("POST", "/me/confirmation-codes", undefined, browser, to);
  const confirm = (browser: string, code: string, to?: Api) =>
    ask("POST", "/me/confirmations", { method: "email", code }, browser, to);
  /** A browser whose code went out over a minute ago and has `tries` wrong tries behind it, and that code. */
  async function sent(tries: number) {
    await proven("member@x.example");
    const browser = await signIn();
    await send(browser);
    const code = lastCode();
    for (let at = 0; at < tries; at += 1) await confirm(browser, wrong(code));
    await admin(`UPDATE auth.verification SET "expiresAt" = "expiresAt" - interval '61 seconds'
      WHERE identifier LIKE 'email-code:%'`);
    return { browser, code };
  }
  const written = (tries: number) => ({
    table: "verification" as const,
    when: `NEW.identifier LIKE 'email-code:%' AND NEW.value LIKE '%"tries":${tries},%'`,
  });
  /** A code that is neither of the two. */
  const neither = (...codes: string[]) => ["000000", "111111", "222222"].find((code) => !codes.includes(code)) ?? "";

  test(
    "the older code never comes back once the new one is sent",
    async () => {
      const { browser, code } = await sent(0);
      const result = await overlapping(
        written(1),
        () => confirm(browser, wrong(code)),
        (to) => send(browser, to),
      );
      expect([result.first, result.second]).toEqual([{ status: 400, code: "code_refused" }, { status: 204 }]);
      expect(lastCode()).not.toBe(code);
      expect(await confirm(browser, code)).toEqual({ status: 400, code: "code_refused" });
      expect(await confirm(browser, lastCode())).toEqual({ status: 204 });
      expect(await confirm(browser, code)).toEqual({ status: 400, code: "code_expired" });
    },
    FORCED_MS,
  );

  test(
    "a try that waits for the new code is counted against it",
    async () => {
      const { browser, code } = await sent(0);
      const result = await overlapping(
        written(0),
        () => send(browser),
        (to) => confirm(browser, code, to),
      );
      expect([result.first, result.second]).toEqual([{ status: 204 }, { status: 400, code: "code_refused" }]);
      const guess = neither(code, lastCode());
      for (let tries = 1; tries < 5; tries += 1)
        expect(await confirm(browser, guess)).toEqual({ status: 400, code: "code_refused" });
      expect(await confirm(browser, lastCode())).toEqual({ status: 400, code: "code_expired" });
    },
    FORCED_MS,
  );

  test(
    "each code gets five wrong tries, however the last one and the new code meet",
    async () => {
      const { browser, code } = await sent(4);
      await overlapping(
        written(5),
        () => confirm(browser, wrong(code)),
        (to) => send(browser, to),
      );
      const guess = neither(code, lastCode());
      await admin(`DELETE FROM auth.verification WHERE identifier LIKE 'code-failures:%'`);
      const answers: unknown[] = [];
      for (let tries = 0; tries < 6; tries += 1) answers.push((await confirm(browser, guess)).code);
      expect(answers).toEqual([...Array.from({ length: 5 }, () => "code_refused"), "code_expired"]);
    },
    FORCED_MS,
  );

  test(
    "wrong tries sent at once are five in all",
    async () => {
      const { browser, code } = await sent(0);
      const answers = await Promise.all(
        Array.from({ length: 8 }, (_, at) => confirm(browser, wrong(code), at % 2 === 0 ? api : replica)),
      );
      expect(answers.filter((answer) => answer.code === "code_refused")).toHaveLength(5);
      expect(await confirm(browser, code)).toEqual({ status: 400, code: "code_expired" });
    },
    FORCED_MS,
  );
});
