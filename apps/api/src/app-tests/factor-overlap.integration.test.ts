// Two changes to one member's ways to confirm at once, each through an API process of its own on one Postgres, as two
// replicas run. The test holds the member's lock until both requests wait for it, in each order, so every pair really
// overlaps: both have passed whatever they check before the lock. Whichever comes first, the outcome must be one the
// rule allows for the two in turn: no change it would have refused, and nothing left open by a way that is gone.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { startFakeSmtp } from "../libs/mail/fake-smtp.ts";
import { LockNamespace, lockNumber } from "../libs/postgres/lock.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { newMember } from "../wiring/test-factor-api.ts";
import { browsersOf, forgetFactors, totp } from "../wiring/test-factor-browsers.ts";
import { WEB_ORIGIN } from "./test-deps/index.ts";
import { authenticatorAnswer } from "./test-deps/software-authenticator.ts";
import { startFactorProcess } from "../wiring/test-factor-process.ts";

const ADDRESS = "member@x.example";
const OTHER = "other@x.example";
const STRONG = [403, "strong_confirmation_required"];
const EXPIRED = [400, "code_expired"];
/** Longer ago than a first way to confirm may be added. */
const EARLIER = 3600;

let postgres: TestPostgres;
let database: string;
let locks: Pool;
/** Holds a row of Better Auth's, so whoever writes it stops there. */
let rows: Pool;
let userId: string;
let replicas: Awaited<ReturnType<typeof startFactorProcess>>[] = [];
const smtp = startFakeSmtp();
const admin = (sql: string) => postgres.sql(database, sql);
const through = (replica: number) =>
  browsersOf(
    admin,
    (request) => fetch(new Request(request.url.replace("http://backend", replicas[replica]?.url ?? ""), request)),
    smtp,
  );
/** The browser that asks the first process, and the one that asks the second. */
const [one, two] = [through(0), through(1)];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  locks = await postgres.connectAs(database, "backend", 1);
  rows = await postgres.connectAs(database, "backend_auth", 1);
  const plan = {
    auth: await postgres.connectionAs(database, "backend_auth"),
    backend: await postgres.connectionAs(database, "backend"),
    smtpPort: smtp.port,
    webOrigin: WEB_ORIGIN,
  };
  replicas = await Promise.all([startFactorProcess(plan), startFactorProcess(plan)]);
  userId = await newMember(admin);
}, 60_000);
beforeEach(async () => {
  smtp.deliveries.length = 0;
  await forgetFactors(admin);
});
afterAll(async () => {
  for (const replica of replicas) await replica.stop();
  await postgres?.stop();
  smtp.stop();
});

type Answer = Awaited<ReturnType<typeof one.outcome>>;
type Work = () => Promise<Answer | Answer[]>;

const waiting = async () =>
  Number(
    await admin(`SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`),
  );

/** Runs both while the member's lock is held, `first` asking for it before `second`, then lets them go in that order. */
async function overlap(first: Work, second: Work): Promise<[Answer | Answer[], Answer | Answer[]]> {
  const asked: Promise<Answer | Answer[]>[] = [];
  await locks.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${lockNumber(LockNamespace.confirmationMethods, userId)}::bigint)`;
    for (const work of [first, second]) {
      asked.push(work());
      for (const end = Date.now() + 5_000; (await waiting()) < asked.length; await Bun.sleep(5))
        if (Date.now() > end) throw new Error(`request ${asked.length} does not wait for the member's lock`);
    }
  });
  return Promise.all(asked) as Promise<[Answer | Answer[], Answer | Answer[]]>;
}

/** The ways to confirm the member has. */
const has = async () => {
  const row =
    await admin(`SELECT (SELECT count(*) FROM auth.passkey), (SELECT count(*) FROM auth."twoFactor" WHERE verified),
    coalesce((SELECT "securityEmail" FROM auth."user" WHERE "securityEmailVerifiedAt" IS NOT NULL), 'none')`);
  const [passkeys, apps, email] = row.split("|");
  return `${passkeys} passkeys, ${apps} apps, ${email}`;
};
/** Whether the browser's session holds a confirmation that still counts for five minutes. */
const confirmed = async (browser: string) =>
  (await admin(`SELECT count(*) FROM auth.verification v JOIN auth.session s ON v.identifier = 'passkey-step-up:' || s.id
    WHERE s.token = '${browser}'`)) === "1";

const withBackupCode = async (browser: string, code: string | undefined) =>
  expect(await one.outcome(browser, "POST", "/me/confirmations", { method: "backup", code })).toBe(204);
/** Asks for `email` as the security email and gives the code it was sent. */
async function askFor(browser: string, email: string) {
  expect(await two.outcome(browser, "POST", "/me/security-email-registrations", { email })).toBe(204);
  return two.mailedCode();
}
/** Starts a passkey and gives the request that adds it. */
async function passkeyReady(browser: string) {
  const { status, body } = await two.startPasskey(browser);
  expect(status).toBe(201);
  const response = await authenticatorAnswer(body.options);
  return () => two.outcome(browser, "POST", "/me/passkeys", { ceremony: body.ceremony, response });
}
/** Answers with the passkey for the deletion of the account. */
const confirmToDelete = async (browser: string, answered: Answer = 204) =>
  expect(
    await one.outcome(browser, "POST", "/me/passkey-assertions", {
      ...(await one.passkeyAnswer(browser)),
      purpose: "account_deletion",
    }),
  ).toEqual(answered);

type Ready = {
  readonly left: Work;
  readonly right: Work;
  /** What must hold once both are answered, beside what the member has. */
  readonly after?: () => Promise<void>;
};
type Case = {
  readonly what: string;
  readonly ready: () => Promise<Ready>;
  /** What `left` and `right` answer when that one is first, and what the member has then. */
  readonly leftFirst: readonly [left: unknown, right: unknown, has: string];
  readonly rightFirst: readonly [left: unknown, right: unknown, has: string];
};

const cases: readonly Case[] = [
  {
    what: "removing the app, and proving an address asked for with a mailed code",
    ready: async () => {
      await one.proven(ADDRESS);
      const [own, other] = [await one.signIn(), await two.signIn(EARLIER)];
      await two.confirmByEmail(other);
      const code = await askFor(other, OTHER);
      await one.confirmByEmail(own);
      const { backupCodes } = await one.addAuthenticator(own);
      await withBackupCode(own, backupCodes[0]);
      return {
        left: () => one.outcome(own, "DELETE", "/me/authenticator"),
        right: () => two.outcome(other, "PUT", "/me/security-email", { code }),
      };
    },
    leftFirst: [204, EXPIRED, `0 passkeys, 0 apps, ${ADDRESS}`],
    rightFirst: [204, EXPIRED, `0 passkeys, 0 apps, ${ADDRESS}`],
  },
  {
    what: "removing the last passkey, and proving an address asked for with it in another browser",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn(EARLIER)];
      const passkey = await one.addPasskey(own);
      await two.confirmByPasskey(other);
      const code = await askFor(other, OTHER);
      await one.confirmByPasskey(own);
      return {
        left: () => one.outcome(own, "DELETE", `/me/passkeys/${passkey}`),
        right: () => two.outcome(other, "PUT", "/me/security-email", { code }),
      };
    },
    leftFirst: [204, EXPIRED, "0 passkeys, 0 apps, none"],
    rightFirst: [204, 204, `0 passkeys, 0 apps, ${OTHER}`],
  },
  {
    what: "removing the last passkey, and asking for an address with it in another browser",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn(EARLIER)];
      const passkey = await one.addPasskey(own);
      await two.confirmByPasskey(other);
      await one.confirmByPasskey(own);
      return {
        left: () => one.outcome(own, "DELETE", `/me/passkeys/${passkey}`),
        right: () => two.outcome(other, "POST", "/me/security-email-registrations", { email: OTHER }),
        // Whatever was mailed proves nothing any more.
        after: async () => {
          const code = two.mailedCode();
          expect(
            await two.outcome(other, "PUT", "/me/security-email", { code: code === "none" ? "123456" : code }),
          ).toEqual(EXPIRED);
        },
      };
    },
    leftFirst: [204, [403, "sign_in_again"], "0 passkeys, 0 apps, none"],
    rightFirst: [204, 204, "0 passkeys, 0 apps, none"],
  },
  {
    what: "replacing the app, and adding a passkey confirmed with it in another browser",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn(EARLIER)];
      const { backupCodes } = await one.addAuthenticator(own);
      await withBackupCode(own, backupCodes[0]);
      await withBackupCode(other, backupCodes[1]);
      return {
        left: async () => {
          const removed = await one.outcome(own, "DELETE", "/me/authenticator");
          const { status, body } = await one.ask<{ uri: string; code?: string }>(
            own,
            "POST",
            "/me/authenticator-registrations",
          );
          if (status !== 201) return [removed, [status, String(body.code)]];
          return [removed, await one.outcome(own, "PUT", "/me/authenticator", { code: totp(body.uri) })];
        },
        right: await passkeyReady(other),
      };
    },
    leftFirst: [[204, 204], [403, "sign_in_again"], "0 passkeys, 1 apps, none"],
    // The passkey is the stronger way by then, and what the old app confirmed has ended.
    rightFirst: [[204, STRONG], 201, "1 passkeys, 0 apps, none"],
  },
  {
    what: "two first ways to confirm: an app, and a passkey",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn()];
      const { body } = await one.ask<{ uri: string }>(own, "POST", "/me/authenticator-registrations");
      return {
        left: () => one.outcome(own, "PUT", "/me/authenticator", { code: totp(body.uri) }),
        right: await passkeyReady(other),
      };
    },
    leftFirst: [204, STRONG, "0 passkeys, 1 apps, none"],
    rightFirst: [STRONG, 201, "1 passkeys, 0 apps, none"],
  },
  {
    what: "removing the security email, and proving another in its place",
    ready: async () => {
      await one.proven(ADDRESS);
      const [own, other] = [await one.signIn(EARLIER), await two.signIn(EARLIER)];
      await one.confirmByEmail(own);
      await two.confirmByEmail(other);
      const code = await askFor(other, OTHER);
      return {
        left: () => one.outcome(own, "DELETE", "/me/security-email"),
        right: () => two.outcome(other, "PUT", "/me/security-email", { code }),
      };
    },
    leftFirst: [204, EXPIRED, "0 passkeys, 0 apps, none"],
    // The address that confirmed the removal is gone, so the new one stays.
    rightFirst: [[403, "passkey_required"], 204, `0 passkeys, 0 apps, ${OTHER}`],
  },
  {
    what: "removing the app, and using a confirmation made with it in another browser",
    ready: async () => {
      await one.proven(ADDRESS);
      const [own, other] = [await one.signIn(), await two.signIn(EARLIER)];
      await one.confirmByEmail(own);
      const { backupCodes } = await one.addAuthenticator(own);
      await withBackupCode(own, backupCodes[0]);
      await withBackupCode(other, backupCodes[1]);
      return {
        left: () => one.outcome(own, "DELETE", "/me/authenticator"),
        right: () => two.outcome(other, "DELETE", "/me/security-email"),
      };
    },
    leftFirst: [204, [403, "passkey_required"], `0 passkeys, 0 apps, ${ADDRESS}`],
    rightFirst: [204, 204, "0 passkeys, 0 apps, none"],
  },
  {
    what: "removing the app, and confirming with its code in another browser",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn()];
      const { uri, backupCodes } = await one.addAuthenticator(own);
      await withBackupCode(own, backupCodes[0]);
      return {
        left: () => one.outcome(own, "DELETE", "/me/authenticator"),
        right: () => two.outcome(other, "POST", "/me/confirmations", { method: "authenticator", code: totp(uri, 1) }),
        after: async () => expect(await confirmed(other)).toBe(false),
      };
    },
    leftFirst: [204, [403, "method_missing"], "0 passkeys, 0 apps, none"],
    rightFirst: [204, 204, "0 passkeys, 0 apps, none"],
  },
  {
    what: "replacing the backup codes, and confirming with an old one in another browser",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn()];
      const { backupCodes } = await one.addAuthenticator(own);
      await withBackupCode(own, backupCodes[0]);
      return {
        left: () => one.outcome(own, "POST", "/me/backup-codes"),
        right: () => two.outcome(other, "POST", "/me/confirmations", { method: "backup", code: backupCodes[1] }),
        after: async () => expect(await confirmed(other)).toBe(false),
      };
    },
    leftFirst: [201, [400, "code_refused"], "0 passkeys, 1 apps, none"],
    rightFirst: [201, 204, "0 passkeys, 1 apps, none"],
  },
  {
    what: "removing a passkey, and confirming with it in another browser",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn()];
      const { backupCodes } = await one.addAuthenticator(own);
      await withBackupCode(own, backupCodes[0]);
      const passkey = await one.addPasskey(own);
      const answer = await two.passkeyAnswer(other);
      return {
        left: () => one.outcome(own, "DELETE", `/me/passkeys/${passkey}`),
        right: () => two.outcome(other, "POST", "/me/passkey-assertions", answer),
        // The app is still there, so a confirmation by the passkey would open every change.
        after: async () => expect(await confirmed(other)).toBe(false),
      };
    },
    leftFirst: [204, [400, "passkey_refused"], "0 passkeys, 1 apps, none"],
    rightFirst: [204, 204, "0 passkeys, 1 apps, none"],
  },
  {
    what: "removing a passkey, and renaming another one, confirmed with a passkey in another browser",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn()];
      const passkey = await one.addPasskey(own);
      await one.confirmByPasskey(own);
      const kept = await one.addPasskey(own);
      await one.confirmByPasskey(own);
      await two.confirmByPasskey(other);
      return {
        left: () => one.outcome(own, "DELETE", `/me/passkeys/${passkey}`),
        right: () => two.outcome(other, "PATCH", `/me/passkeys/${kept}`, { name: "Phone" }),
      };
    },
    leftFirst: [204, [403, "passkey_required"], "1 passkeys, 0 apps, none"],
    rightFirst: [204, 200, "1 passkeys, 0 apps, none"],
  },
  {
    what: "removing the security email, and confirming with a code sent to it in another browser",
    ready: async () => {
      await one.proven(ADDRESS);
      const [own, other] = [await one.signIn(), await two.signIn()];
      await one.confirmByEmail(own);
      expect(await two.outcome(other, "POST", "/me/confirmation-codes")).toBe(204);
      const code = two.mailedCode();
      return {
        left: () => one.outcome(own, "DELETE", "/me/security-email"),
        right: () => two.outcome(other, "POST", "/me/confirmations", { method: "email", code }),
        after: async () => expect(await confirmed(other)).toBe(false),
      };
    },
    leftFirst: [204, [403, "method_missing"], "0 passkeys, 0 apps, none"],
    rightFirst: [204, 204, "0 passkeys, 0 apps, none"],
  },
  // The sign-in in the other browser is too long ago to do without a confirmation once no way to confirm is left.
  ...(
    [
      ["deleting the account", "DELETE", "/me/account", 204],
      // The test's API gathers nothing, which it answers as no session.
      ["downloading everything", "GET", "/me/export", [401, "no_session"]],
    ] as const
  ).map(([what, method, path, passed]): Case => ({
    what: `removing the last passkey, and ${what}, confirmed with it in another browser`,
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn(EARLIER)];
      const passkey = await one.addPasskey(own);
      await one.confirmByPasskey(own);
      await (method === "DELETE" ? confirmToDelete(other) : two.confirmByPasskey(other));
      return {
        left: () => one.outcome(own, "DELETE", `/me/passkeys/${passkey}`),
        right: () => two.outcome(other, method, path),
        after: async () => expect(await confirmed(other)).toBe(false),
      };
    },
    leftFirst: [204, [403, "sign_in_again"], "0 passkeys, 0 apps, none"],
    rightFirst: [204, passed, "0 passkeys, 0 apps, none"],
  })),
  {
    what: "downloading everything and deleting the account, with one confirmation made for deleting",
    ready: async () => {
      const own = await one.signIn(EARLIER);
      await one.addPasskey(await one.signIn());
      await confirmToDelete(own);
      return {
        left: () => one.outcome(own, "GET", "/me/export"),
        right: () => two.outcome(own, "DELETE", "/me/account"),
        after: async () => expect(await confirmed(own)).toBe(false),
      };
    },
    leftFirst: [[401, "no_session"], [403, "passkey_required"], "1 passkeys, 0 apps, none"],
    rightFirst: [[403, "passkey_required"], 204, "1 passkeys, 0 apps, none"],
  },
  {
    what: "removing the app and the passkey, each confirmed with itself: both stand, as they would one after the other",
    ready: async () => {
      const [own, other] = [await one.signIn(), await two.signIn()];
      const { backupCodes } = await one.addAuthenticator(own);
      await withBackupCode(own, backupCodes[0]);
      const passkey = await one.addPasskey(own);
      await two.confirmByPasskey(other);
      return {
        left: () => one.outcome(own, "DELETE", "/me/authenticator"),
        right: () => two.outcome(other, "DELETE", `/me/passkeys/${passkey}`),
      };
    },
    leftFirst: [204, 204, "0 passkeys, 0 apps, none"],
    rightFirst: [204, 204, "0 passkeys, 0 apps, none"],
  },
];

describe("two at once, in two processes", () => {
  for (const { what, ready, leftFirst, rightFirst } of cases) {
    test(`${what}; the first one first`, async () => {
      const { left, right, after } = await ready();
      const [a, b] = await overlap(left, right);
      expect([a, b, await has()] as unknown[]).toEqual([...leftFirst]);
      await after?.();
    });
    test(`${what}; the second one first`, async () => {
      const { left, right, after } = await ready();
      const [b, a] = await overlap(right, left);
      expect([a, b, await has()] as unknown[]).toEqual([...rightFirst]);
      await after?.();
    });
  }
});

test("a passkey's answer that proved right and could not be kept confirms nothing", async () => {
  const own = await one.signIn();
  await one.addPasskey(own);
  await admin(`CREATE FUNCTION auth.no_deletion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.value LIKE '% for account_deletion' THEN RAISE EXCEPTION 'away'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER no_deletion BEFORE INSERT OR UPDATE ON auth.verification
      FOR EACH ROW EXECUTE FUNCTION auth.no_deletion()`);
  try {
    await confirmToDelete(own, [500, "failed"]);
  } finally {
    await admin("DROP TRIGGER no_deletion ON auth.verification; DROP FUNCTION auth.no_deletion()");
  }
  expect(await confirmed(own)).toBe(false);
});

describe("going on after a sign-in alone with a deletion that began by request, in two processes", () => {
  const REQUEST = `identifier = 'account-delete-request:' || (SELECT id FROM auth."user")`;
  const [WENT_ON, REFUSED] = [
    [503, "records_failed"],
    [403, "passkey_required"],
  ];
  /** Such a deletion, of a member with two passkeys; what removes one of them, and what goes on. */
  async function stopped() {
    const own = await one.signIn();
    const passkey = await one.addPasskey(own);
    await one.confirmByPasskey(own);
    await one.addPasskey(own);
    // Asked for and begun through the routes; the days between are taken off its time.
    const asking = await two.signIn();
    expect(await two.outcome(asking, "POST", "/me/account/deletion-request")).toBe(201);
    await admin(`UPDATE auth.verification SET value = replace(value, split_part(value, ' ', 1),
      to_char(now() AT TIME ZONE 'utc' - interval '4 days', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) WHERE ${REQUEST}`);
    expect(await two.outcome(asking, "DELETE", "/me/account?records=delete")).toEqual(WENT_ON);
    await one.confirmByPasskey(own);
    return {
      remove: () => one.outcome(own, "DELETE", `/me/passkeys/${passkey}`),
      goOn: () => two.outcome(asking, "DELETE", "/me/account"),
    };
  }
  const until = async (what: string, holds: () => Promise<boolean>) => {
    for (const end = Date.now() + 5_000; !(await holds()); await Bun.sleep(5))
      if (Date.now() > end) throw new Error(`not so in time: ${what}`);
  };

  test("a way removed once it is let through comes too late, and waits until that is written down", async () => {
    const { remove, goOn } = await stopped();
    const answers: Promise<Answer>[] = [];
    await rows.begin(async (tx) => {
      await tx.unsafe(`SELECT 1 FROM auth.verification WHERE ${REQUEST} FOR UPDATE`);
      answers.push(goOn());
      await until(
        "it writes down that it goes on",
        async () =>
          (await admin(`SELECT count(*) FROM pg_locks WHERE locktype = 'transactionid' AND NOT granted`)) !== "0",
      );
      answers.push(remove());
      await until("the removal waits", async () => (await waiting()) === 1);
    });
    expect(await Promise.all(answers)).toEqual([WENT_ON, 204]);
    expect(await goOn()).toEqual(REFUSED);
  });

  test("a way removed before that is seen, also by one that has asked already", async () => {
    const { remove, goOn } = await stopped();
    let answer: Promise<Answer> | undefined;
    await locks.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${lockNumber(LockNamespace.deletionRequest, userId)}::bigint)`;
      answer = goOn();
      await until("it waits for its turn", async () => (await waiting()) === 1);
      expect(await remove()).toBe(204);
    });
    expect(await answer).toEqual(REFUSED);
  });
});
