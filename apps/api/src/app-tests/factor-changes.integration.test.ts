// Adding and removing the ways to confirm through the real routes, against the migrated database, Better Auth and a
// mail server that keeps what it is given: which confirmation opens a change, that none opens it by a detour, and who
// hears of it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { startFakeSmtp } from "../libs/mail/fake-smtp.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createFactorApi, newMember } from "../wiring/test-factor-api.ts";
import { browsersOf, forgetFactors, totp } from "../wiring/test-factor-browsers.ts";
import { WEB_ORIGIN } from "./test-deps/index.ts";
import { authenticatorAnswer } from "./test-deps/software-authenticator.ts";

const ADDRESS = "member@x.example";

let postgres: TestPostgres;
let database: string;
let made: ReturnType<typeof createFactorApi>;
let userId: string;
/** How many of the inbox's next writes fail, as on a database that is away, and how many were tried. */
let inboxFails = 0;
/** Whether such a write was made all the same, and only its answer was lost. */
let inboxLosesAnswer = false;
let inboxTries = 0;
const smtp = startFakeSmtp();
const logged: string[] = [];
const admin = (sql: string) => postgres.sql(database, sql);
const {
  signIn,
  ask,
  outcome,
  mailedCode,
  proven,
  confirmByEmail,
  startPasskey,
  addPasskey,
  confirmByPasskey,
  addAuthenticator,
} = browsersOf(admin, async (request) => made.api.handle(request), smtp);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  made = createFactorApi(
    {
      auth: await postgres.connectionAs(database, "backend_auth"),
      backend: await postgres.connectionAs(database, "backend"),
      smtpPort: smtp.port,
      webOrigin: WEB_ORIGIN,
    },
    {
      aroundNotice: async (insert) => {
        inboxTries += 1;
        const fails = inboxTries <= inboxFails;
        if (!fails || inboxLosesAnswer) await insert();
        if (fails) throw new Error("postgres down");
      },
      write: (line) => void logged.push(line),
    },
  );
  userId = await newMember(admin);
});

beforeEach(async () => {
  smtp.deliveries.length = 0;
  smtp.does("take");
  logged.length = 0;
  inboxFails = 0;
  inboxLosesAnswer = false;
  inboxTries = 0;
  await forgetFactors(admin);
});

afterAll(async () => {
  await made?.close();
  await postgres?.stop();
  smtp.stop();
});

const STRONG = [403, "strong_confirmation_required"];
/** Every request that adds or removes a way to confirm, or replaces the backup codes, which are one. */
const changes = (passkey: string) =>
  [
    ["POST", "/me/passkey-registrations"],
    ["DELETE", `/me/passkeys/${passkey}`],
    ["POST", "/me/authenticator-registrations"],
    ["PUT", "/me/authenticator", { code: "123456" }],
    ["DELETE", "/me/authenticator"],
    ["POST", "/me/backup-codes"],
    ["POST", "/me/security-email-registrations", { email: "other@x.example" }],
    ["DELETE", "/me/security-email"],
  ] as const;

describe("which confirmation opens a change", () => {
  test("with a passkey, a mailed code opens none of them, and the passkey opens them", async () => {
    const browser = await signIn();
    const passkey = await addPasskey(browser);
    await proven(ADDRESS);
    await confirmByEmail(browser);
    for (const [method, path, body] of changes(passkey))
      expect([path, await outcome(browser, method, path, body)]).toEqual([path, STRONG]);
    expect(smtp.deliveries).toEqual([]);
    await confirmByPasskey(browser);
    expect((await startPasskey(browser)).status).toBe(201);
    expect(await outcome(browser, "DELETE", "/me/security-email")).toBe(204);
  });

  test("with an authenticator app alone, its code and a backup code open them, a mailed code does not", async () => {
    const browser = await signIn();
    const { uri, backupCodes } = await addAuthenticator(browser);
    await proven(ADDRESS);
    await confirmByEmail(browser);
    const none = randomUUID();
    for (const [method, path, body] of changes(none).filter(([, at]) => !at.endsWith(none)))
      expect([path, await outcome(browser, method, path, body)]).toEqual([path, STRONG]);
    const confirm = (method: string, code: string) =>
      outcome(browser, "POST", "/me/confirmations", { method, code: code });
    expect(await confirm("backup", backupCodes[0] ?? "")).toBe(204);
    expect((await startPasskey(browser)).status).toBe(201);
    await confirmByEmail(browser);
    expect(await outcome(browser, "POST", "/me/passkey-registrations")).toEqual(STRONG);
    expect(await confirm("authenticator", totp(uri, 1))).toBe(204);
    expect((await startPasskey(browser)).status).toBe(201);
  });

  test("with a security email alone, a mailed code adds the first passkey, and nothing after it", async () => {
    await proven(ADDRESS);
    const browser = await signIn(3600);
    expect(await outcome(browser, "POST", "/me/passkey-registrations")).toEqual([403, "passkey_required"]);
    await confirmByEmail(browser);
    const passkey = await addPasskey(browser);
    for (const [method, path, body] of changes(passkey))
      expect([path, await outcome(browser, method, path, body)]).toEqual([path, STRONG]);
  });

  test("with a security email alone, a mailed code removes and replaces it", async () => {
    await proven(ADDRESS);
    const browser = await signIn(3600);
    await confirmByEmail(browser);
    expect(await outcome(browser, "POST", "/me/security-email-registrations", { email: "new@x.example" })).toBe(204);
    expect(await outcome(browser, "PUT", "/me/security-email", { code: mailedCode() })).toBe(204);
    // The mailed code that opened it went to the address that is gone.
    expect(await outcome(browser, "DELETE", "/me/security-email")).toEqual([403, "passkey_required"]);
    await confirmByEmail(browser);
    expect(await outcome(browser, "DELETE", "/me/security-email")).toBe(204);
  });

  test("a passkey started under a mailed code cannot be finished once the member has another", async () => {
    await proven(ADDRESS);
    const [one, other] = [await signIn(3600), await signIn(3600)];
    await confirmByEmail(one);
    const { body } = await startPasskey(one);
    await confirmByEmail(other);
    await addPasskey(other);
    const response = await authenticatorAnswer(body.options);
    expect(await outcome(one, "POST", "/me/passkeys", { ceremony: body.ceremony, response })).toEqual(STRONG);
  });

  test("an address asked for under a mailed code is not proven once the member has a passkey", async () => {
    await proven(ADDRESS);
    const [one, other] = [await signIn(3600), await signIn(3600)];
    await confirmByEmail(one);
    expect(await outcome(one, "POST", "/me/security-email-registrations", { email: "new@x.example" })).toBe(204);
    const code = mailedCode();
    await confirmByEmail(other);
    await addPasskey(other);
    expect(await outcome(one, "PUT", "/me/security-email", { code })).toEqual([400, "code_expired"]);
    expect(await admin(`SELECT "securityEmail" FROM auth."user"`)).toBe(ADDRESS);
  });

  test("an address asked for with a passkey is proven", async () => {
    const browser = await signIn();
    await addPasskey(browser);
    await confirmByPasskey(browser);
    expect(await outcome(browser, "POST", "/me/security-email-registrations", { email: ADDRESS })).toBe(204);
    expect(await outcome(browser, "PUT", "/me/security-email", { code: mailedCode() })).toBe(204);
  });
});

describe("a code that proves a new address", () => {
  test("ends when a way to confirm is removed, and a code to confirm with does not", async () => {
    const [own, asking, confirming] = [await signIn(), await signIn(), await signIn()];
    const { backupCodes } = await addAuthenticator(own);
    const byBackupCode = async (browser: string, code: string | undefined) =>
      expect(await outcome(browser, "POST", "/me/confirmations", { method: "backup", code })).toBe(204);
    await proven(ADDRESS);
    await byBackupCode(asking, backupCodes[0]);
    expect(await outcome(asking, "POST", "/me/security-email-registrations", { email: "new@x.example" })).toBe(204);
    const setup = mailedCode();
    expect(await outcome(confirming, "POST", "/me/confirmation-codes")).toBe(204);
    const confirm = mailedCode();
    await byBackupCode(own, backupCodes[1]);
    expect(await outcome(own, "DELETE", "/me/authenticator")).toBe(204);
    expect(await outcome(asking, "PUT", "/me/security-email", { code: setup })).toEqual([400, "code_expired"]);
    expect(await outcome(confirming, "POST", "/me/confirmations", { method: "email", code: confirm })).toBe(204);
  });

  test("ends with its minute, not with its place in the day: the next one can be sent at once", async () => {
    const [own, asking] = [await signIn(), await signIn()];
    const { backupCodes } = await addAuthenticator(own);
    const withBackup = async (browser: string, at: number) =>
      expect(await outcome(browser, "POST", "/me/confirmations", { method: "backup", code: backupCodes[at] })).toBe(
        204,
      );
    const ask = () => outcome(asking, "POST", "/me/security-email-registrations", { email: "new@x.example" });
    await withBackup(asking, 0);
    for (let sent = 1; sent <= 5; sent += 1) {
      await withBackup(own, sent);
      const passkey = await addPasskey(own);
      expect(await ask()).toBe(204);
      if (sent === 1) expect(await ask()).toEqual([429, "too_soon"]);
      await confirmByPasskey(own);
      expect(await outcome(own, "DELETE", `/me/passkeys/${passkey}`)).toBe(204);
    }
    expect(await ask()).toEqual([429, "daily_limit"]);
  });
});

describe("a confirmation once its method is gone", () => {
  /** Whether a session's confirmation still opens what any confirmation opens, such as ending the other browsers. */
  const confirmed = async (browser: string) =>
    (await admin(`SELECT count(*) FROM auth.verification v JOIN auth.session s ON v.identifier = 'passkey-step-up:' || s.id
      WHERE s.token = '${browser}'`)) === "1";

  test("an authenticator's and a backup code's end in every browser when the app is removed, a passkey's stays", async () => {
    const [own, app, backup, leaving] = [await signIn(), await signIn(), await signIn(), await signIn()];
    const { uri, backupCodes } = await addAuthenticator(own);
    const confirm = (browser: string, method: string, code: string | undefined, purpose?: string) =>
      outcome(browser, "POST", "/me/confirmations", { method, code, purpose });
    expect(await confirm(own, "backup", backupCodes[0])).toBe(204);
    await addPasskey(own);
    await confirmByPasskey(own);
    expect(await confirm(app, "authenticator", totp(uri, 1))).toBe(204);
    expect(await confirm(backup, "backup", backupCodes[1])).toBe(204);
    expect(await confirm(leaving, "backup", backupCodes[2], "account_deletion")).toBe(204);
    expect(await confirmed(leaving)).toBe(true);
    expect(await outcome(own, "DELETE", "/me/authenticator")).toBe(204);
    expect(await Promise.all([own, app, backup, leaving].map(confirmed))).toEqual([true, false, false, false]);
    expect(await outcome(app, "POST", "/me/passkey-registrations")).toEqual(STRONG);
  });

  test("a backup code's ends when the codes are replaced, an authenticator's stays", async () => {
    const [own, backup] = [await signIn(), await signIn()];
    const { uri, backupCodes } = await addAuthenticator(own);
    expect(await outcome(own, "POST", "/me/confirmations", { method: "authenticator", code: totp(uri, 1) })).toBe(204);
    expect(await outcome(backup, "POST", "/me/confirmations", { method: "backup", code: backupCodes[0] })).toBe(204);
    expect(await outcome(own, "POST", "/me/backup-codes")).toBe(201);
    expect(await Promise.all([own, backup].map(confirmed))).toEqual([true, false]);
  });

  test("a backup code's stays when another code of the same list is used, the last one included", async () => {
    const [own, other] = [await signIn(), await signIn()];
    const { backupCodes } = await addAuthenticator(own);
    const [first, ...rest] = backupCodes;
    const confirm = (browser: string, code: string | undefined) =>
      outcome(browser, "POST", "/me/confirmations", { method: "backup", code });
    expect(await confirm(own, first)).toBe(204);
    for (const code of rest) expect(await confirm(other, code)).toBe(204);
    expect(await outcome(own, "DELETE", "/me/authenticator")).toBe(204);
  });

  test("a passkey's ends in every browser when a passkey is removed", async () => {
    const [own, other] = [await signIn(), await signIn()];
    const passkey = await addPasskey(own);
    await confirmByPasskey(own);
    await addPasskey(own);
    await confirmByPasskey(other);
    expect(await outcome(own, "DELETE", `/me/passkeys/${passkey}`)).toBe(204);
    expect(await Promise.all([own, other].map(confirmed))).toEqual([false, false]);
  });

  test.each(["removed", "replaced"])("a mailed code's ends in every browser when the address is %s", async (how) => {
    await proven(ADDRESS);
    const [own, other] = [await signIn(3600), await signIn(3600)];
    await confirmByEmail(own);
    await confirmByEmail(other);
    if (how === "removed") expect(await outcome(own, "DELETE", "/me/security-email")).toBe(204);
    else {
      await ask(own, "POST", "/me/security-email-registrations", { email: "new@x.example" });
      expect(await outcome(own, "PUT", "/me/security-email", { code: mailedCode() })).toBe(204);
    }
    expect(await confirmed(other)).toBe(false);
  });

  test("another member's confirmation stays", async () => {
    const own = await signIn();
    await addAuthenticator(own);
    await admin(`INSERT INTO auth.verification (identifier, value, "expiresAt")
      VALUES ('passkey-step-up:other', '${randomUUID()} authenticator x', now() + interval '5 minutes')`);
    await admin(`INSERT INTO auth.verification (identifier, value, "expiresAt") SELECT 'passkey-step-up:' || s.id,
      '${userId} authenticator ' || app.id, now() + interval '5 minutes' FROM auth.session s, auth."twoFactor" app`);
    expect(await outcome(own, "DELETE", "/me/authenticator")).toBe(204);
    expect(await admin("SELECT identifier FROM auth.verification WHERE identifier LIKE 'passkey-step-up:%'")).toBe(
      "passkey-step-up:other",
    );
  });
});

type Listed = { data: { reason: string; topic: string | null; own?: true }[]; count: number };
const inbox = async (browser: string) =>
  (await ask<Listed>(browser, "GET", "/me/notifications")).body.data.map(({ reason, topic }) => [reason, topic]);
const mails = () => smtp.deliveries.map(({ recipients, message }) => [recipients, message] as const);

/** Each change of a factor, ready to run in `browser`, which confirmed as it must, and what the member is told of it. */
const told: readonly (readonly [string, (browser: string) => Promise<() => Promise<unknown>>, string])[] = [
  ["passkey_added", async (browser) => () => addPasskey(browser), "A passkey was added to your unset account."],
  [
    "passkey_removed",
    async (browser) => {
      const passkey = await addPasskey(browser);
      await confirmByPasskey(browser);
      return () => outcome(browser, "DELETE", `/me/passkeys/${passkey}`);
    },
    "A passkey was removed from your unset account.",
  ],
  [
    "authenticator_added",
    async (browser) => () => addAuthenticator(browser),
    "An authenticator app was connected to your unset account.",
  ],
  [
    "authenticator_removed",
    async (browser) => {
      const { backupCodes } = await addAuthenticator(browser);
      await ask(browser, "POST", "/me/confirmations", { method: "backup", code: backupCodes[0] });
      return () => outcome(browser, "DELETE", "/me/authenticator");
    },
    "The authenticator app was removed from your unset account.",
  ],
  [
    "backup_codes_replaced",
    async (browser) => {
      const { backupCodes } = await addAuthenticator(browser);
      await ask(browser, "POST", "/me/confirmations", { method: "backup", code: backupCodes[0] });
      return () => outcome(browser, "POST", "/me/backup-codes");
    },
    "The backup codes of your unset account were replaced.",
  ],
  [
    "email_changed",
    async (browser) => {
      await ask(browser, "POST", "/me/security-email-registrations", { email: "new@x.example" });
      const code = mailedCode();
      return () => outcome(browser, "PUT", "/me/security-email", { code });
    },
    "The email for codes on your unset account was changed.",
  ],
  [
    "email_removed",
    async (browser) => () => outcome(browser, "DELETE", "/me/security-email"),
    "This address was removed from your unset account.",
  ],
];

describe("who hears of a change", () => {
  test.each(told)(
    "%s: every other browser, one signed in later too, and the address proven before it",
    async (what, ready, says) => {
      await proven(ADDRESS);
      const [browser, older] = [await signIn(60), await signIn(3600)];
      await confirmByEmail(browser);
      const change = await ready(browser);
      smtp.deliveries.length = 0;
      await admin("DELETE FROM app.notification");
      await change();
      expect(await inbox(older)).toEqual([["security_changed", what]]);
      expect(await inbox(await signIn())).toEqual([["security_changed", what]]);
      expect(await inbox(browser)).toEqual([]);
      const [[to, message] = [[], ""], ...more] = mails();
      expect([to, more]).toEqual([[ADDRESS], []]);
      expect(message).toContain(says);
      expect(message).not.toContain("new@x.example");
    },
  );

  test("a first security email is told in the inbox, and mailed to nobody", async () => {
    const [browser, other] = [await signIn(), await signIn()];
    await ask(browser, "POST", "/me/security-email-registrations", { email: ADDRESS });
    const code = mailedCode();
    smtp.deliveries.length = 0;
    expect(await outcome(browser, "PUT", "/me/security-email", { code })).toBe(204);
    expect(await inbox(other)).toEqual([["security_changed", "email_added"]]);
    expect(smtp.deliveries).toEqual([]);
  });

  test("another browser may dismiss it for itself", async () => {
    const [browser, one, other] = [await signIn(), await signIn(), await signIn()];
    await addPasskey(browser);
    const entry = (await ask<{ data: { id: string }[] }>(one, "GET", "/me/notifications")).body.data[0];
    expect(await outcome(one, "POST", "/me/notifications/dismissals", { ids: [entry?.id] })).toBe(204);
    expect(await inbox(one)).toEqual([]);
    expect(await inbox(other)).toHaveLength(1);
  });

  test.each([
    [1, false],
    [2, false],
    [1, true],
  ])(
    "a notice whose write fails %d times, made all the same: %p, is there once when the change is answered",
    async (fails, made) => {
      const [browser, other] = [await signIn(), await signIn()];
      [inboxFails, inboxLosesAnswer] = [fails, made];
      await addPasskey(browser);
      expect(await inbox(other)).toEqual([["security_changed", "passkey_added"]]);
      expect(inboxTries).toBe(fails + 1);
      expect(logged).toEqual([]);
    },
  );

  test("a change that is refused, fails or changes nothing tells nobody", async () => {
    const [browser, other] = [await signIn(), await signIn()];
    const passkey = await addPasskey(browser);
    await proven(ADDRESS);
    await admin("DELETE FROM app.notification");
    expect(await outcome(browser, "DELETE", `/me/passkeys/${passkey}`)).toEqual(STRONG);
    await confirmByPasskey(browser);
    expect(await outcome(browser, "DELETE", `/me/passkeys/${randomUUID()}`)).toEqual([404, "not_found"]);
    expect(await outcome(browser, "DELETE", "/me/authenticator")).toEqual([404, "not_found"]);
    const { body } = await startPasskey(browser);
    const response = await authenticatorAnswer(body.options, { origin: "https://elsewhere.example" });
    expect(await outcome(browser, "POST", "/me/passkeys", { ceremony: body.ceremony, response })).toEqual([
      400,
      "passkey_refused",
    ]);
    expect((await ask(browser, "POST", "/me/authenticator-registrations")).status).toBe(201);
    expect(await inbox(other)).toEqual([]);
    expect(smtp.deliveries).toEqual([]);
  });

  test.each([
    ["the inbox refuses it", () => void (inboxFails = Infinity), ["account.security_notice_failed"]],
    ["the mail server refuses it", () => smtp.does("refuse_message"), ["account.security_mail_failed"]],
  ])("a change stays made when %s, and the log says so without the address", async (_what, breaks, events) => {
    await proven(ADDRESS);
    const [browser, other] = [await signIn(3600), await signIn()];
    await confirmByEmail(browser);
    logged.length = 0;
    breaks();
    await addPasskey(browser);
    expect(await admin("SELECT count(*) FROM auth.passkey")).toBe("1");
    expect(logged.map((line) => (JSON.parse(line) as { event: string }).event)).toEqual(events);
    expect(logged.join()).not.toContain("x.example");
    // One way failing does not keep the other from going out.
    expect((await inbox(other)).length + smtp.deliveries.length).toBe(1);
  });
});

/** What ends a way: the write that takes or replaces it, how to get there, and what is left when it was not done. */
type Ending = readonly [
  what: string,
  write: string,
  /** Confirms with the way in both browsers, and gives the change. */
  ready: (browser: string, other: string) => Promise<() => Promise<unknown>>,
  left: string,
];
const confirmsWith = (browser: string, code: string | undefined) =>
  outcome(browser, "POST", "/me/confirmations", { method: "backup", code });
const endings: readonly Ending[] = [
  [
    "removing a passkey",
    `DELETE ON auth.passkey`,
    async (browser, other) => {
      const passkey = await addPasskey(browser);
      await confirmByPasskey(browser);
      await confirmByPasskey(other);
      return () => outcome(browser, "DELETE", `/me/passkeys/${passkey}`);
    },
    "1 passkeys, 0 apps, none",
  ],
  [
    "removing the app",
    `DELETE ON auth."twoFactor"`,
    async (browser, other) => {
      const { backupCodes } = await addAuthenticator(browser);
      await confirmsWith(browser, backupCodes[0]);
      await confirmsWith(other, backupCodes[1]);
      return () => outcome(browser, "DELETE", "/me/authenticator");
    },
    "0 passkeys, 1 apps, none",
  ],
  [
    "replacing the backup codes",
    `UPDATE ON auth."twoFactor"`,
    async (browser, other) => {
      const { backupCodes } = await addAuthenticator(browser);
      await confirmsWith(browser, backupCodes[0]);
      await confirmsWith(other, backupCodes[1]);
      return () => outcome(browser, "POST", "/me/backup-codes");
    },
    "0 passkeys, 1 apps, none",
  ],
  [
    "changing the security email",
    `UPDATE OF "securityEmail" ON auth."user"`,
    async (browser, other) => {
      await proven(ADDRESS);
      await confirmByEmail(browser);
      await confirmByEmail(other);
      await ask(browser, "POST", "/me/security-email-registrations", { email: "new@x.example" });
      const code = mailedCode();
      return () => outcome(browser, "PUT", "/me/security-email", { code });
    },
    `0 passkeys, 0 apps, ${ADDRESS}`,
  ],
  [
    "removing the security email",
    `UPDATE OF "securityEmail" ON auth."user"`,
    async (browser, other) => {
      await proven(ADDRESS);
      await confirmByEmail(browser);
      await confirmByEmail(other);
      return () => outcome(browser, "DELETE", "/me/security-email");
    },
    `0 passkeys, 0 apps, ${ADDRESS}`,
  ],
];

describe("a change that stops between ending what its way confirmed and taking the way", () => {
  /** Runs `work` while Postgres refuses `write`, as when it goes away right there. */
  async function refusing<T>(write: string, when: string, work: () => Promise<T>): Promise<T> {
    await admin(`CREATE OR REPLACE FUNCTION public.refuse() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'refused for a test'; END $$`);
    await admin(`CREATE TRIGGER refuse BEFORE ${write} FOR EACH ROW ${when} EXECUTE FUNCTION public.refuse()`);
    try {
      return await work();
    } finally {
      await admin(`DROP TRIGGER refuse ON ${write.slice(write.indexOf(" ON ") + 4)}`);
    }
  }
  const has = async () => {
    const row = await admin(`SELECT (SELECT count(*) FROM auth.passkey),
      (SELECT count(*) FROM auth."twoFactor" WHERE verified), coalesce((SELECT "securityEmail" FROM auth."user"), 'none')`);
    const [passkeys, apps, email] = row.split("|");
    return `${passkeys} passkeys, ${apps} apps, ${email}`;
  };
  /** How many of the member's sessions have a confirmation. */
  const confirmed = () => admin(`SELECT count(*) FROM auth.verification WHERE identifier LIKE 'passkey-step-up:%'`);

  test.each(endings)("%s: the way that could not be taken confirms anew", async (_what, write, ready, left) => {
    const [browser, other] = [await signIn(), await signIn()];
    const change = await ready(browser, other);
    await admin("DELETE FROM app.notification");
    expect(await confirmed()).toBe("2");
    expect(await refusing(write, "", change)).toEqual(expect.arrayContaining([expect.any(Number)]));
    expect([await has(), await confirmed()]).toEqual([left, "0"]);
    expect(await inbox(other)).toEqual([]);
  });

  test.each(endings)("%s: nothing is taken while what it confirmed stands", async (_what, _write, ready, left) => {
    const [browser, other] = [await signIn(), await signIn()];
    const change = await ready(browser, other);
    await admin("DELETE FROM app.notification");
    const stepUp = "WHEN (old.identifier LIKE 'passkey-step-up:%')";
    expect(await refusing("DELETE ON auth.verification", stepUp, change)).toEqual(
      expect.arrayContaining([expect.any(Number)]),
    );
    expect([await has(), await confirmed()]).toEqual([left, "2"]);
    expect(await inbox(other)).toEqual([]);
  });

  test("asking to remove a passkey that is not there ends nothing", async () => {
    const browser = await signIn();
    await addPasskey(browser);
    await confirmByPasskey(browser);
    expect(await outcome(browser, "DELETE", `/me/passkeys/${randomUUID()}`)).toEqual([404, "not_found"]);
    expect(await confirmed()).toBe("1");
  });
});

describe("wrong codes", () => {
  const guess = (browser: string) =>
    outcome(browser, "POST", "/me/confirmations", { method: "authenticator", code: "000000" });
  /** Ends every count's fifteen minutes or day, by the start of its key. */
  const lapse = (key: string) => admin(`DELETE FROM auth.verification WHERE identifier LIKE '${key}%'`);
  const REFUSED = [400, "code_refused"];
  const LOCKED = [429, "locked"];

  test("ten in one browser lock codes there, and not in the member's other browser", async () => {
    const [stolen, own] = [await signIn(), await signIn()];
    const { backupCodes } = await addAuthenticator(own);
    for (let wrong = 0; wrong < 10; wrong += 1) expect(await guess(stolen)).toEqual(REFUSED);
    expect(await guess(stolen)).toEqual(LOCKED);
    expect(await outcome(own, "POST", "/me/confirmations", { method: "backup", code: backupCodes[0] })).toBe(204);
  });

  test("one browser gets thirty a day, all of the member's together a hundred", async () => {
    await addAuthenticator(await signIn());
    let wrong = 0;
    for (const most of [30, 30, 30, 10]) {
      const browser = await signIn();
      for (let here = 0; here < most; here += 1) {
        if (here % 10 === 0) await lapse("code-failures:");
        expect([wrong, await guess(browser)]).toEqual([wrong, REFUSED]);
        wrong += 1;
      }
      await lapse("code-failures:");
      expect([wrong, await guess(browser)]).toEqual([wrong, LOCKED]);
    }
    expect(await guess(await signIn())).toEqual(LOCKED);
  }, 60_000);
});

describe("codes by email in a day", () => {
  const send = (browser: string) => outcome(browser, "POST", "/me/confirmation-codes");
  /** Lets the minute between two codes pass. */
  const later = () => admin(`DELETE FROM auth.verification WHERE identifier LIKE 'email-code:%'`);

  test("a browser that used up its five leaves the member's other browser its own, up to fifteen in all", async () => {
    await proven(ADDRESS);
    for (let browsers = 0; browsers < 3; browsers += 1) {
      const browser = await signIn();
      for (let sent = 0; sent < 5; sent += 1) {
        expect(await send(browser)).toBe(204);
        await later();
      }
      expect(await send(browser)).toEqual([429, "daily_limit"]);
    }
    expect(await send(await signIn())).toEqual([429, "daily_limit"]);
    expect(smtp.deliveries).toHaveLength(15);
  });

  test("tags of one address share its day, and the code goes to the address as written", async () => {
    const start = async (email: string) =>
      outcome(await signIn(), "POST", "/me/security-email-registrations", { email });
    for (const tag of ["a", "b", "c", "d", "e"]) expect(await start(`member+${tag}@x.example`)).toBe(204);
    expect(await start("member+f@x.example")).toEqual([429, "daily_limit"]);
    expect(await start("member@x.example")).toEqual([429, "daily_limit"]);
    expect(await start("mem.ber@x.example")).toBe(204);
    expect(smtp.deliveries.flatMap(({ recipients }) => recipients)).toEqual([
      ...["a", "b", "c", "d", "e"].map((tag) => `member+${tag}@x.example`),
      "mem.ber@x.example",
    ]);
  });
});
