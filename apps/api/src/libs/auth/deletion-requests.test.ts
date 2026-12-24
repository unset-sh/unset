// Deletion requests over a stand-in Better Auth: the verification table as a map, a clock the test moves, and sessions
// the test picks.
import { describe, expect, test } from "bun:test";
import { DELETE_WAIT_S, DELETE_WINDOW_S, SIGN_IN_FINISHES_S } from "../../modules/account/contracts.ts";
import type { Mail } from "../../modules/security/confirmation/contracts.ts";
import { type Auth, deletionRequestKey } from "./better-auth.ts";
import { createDeletionRequests } from "./deletion-requests.ts";

const HOUR_S = 60 * 60;
const START = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const utc = (offsetS: number) =>
  `${new Date(START.getTime() + offsetS * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

type Session = { id: string; signedInAt: Date };

function world(
  options: {
    passkeys?: number;
    email?: string;
    confirmed?: boolean;
    announceFails?: boolean;
    beforeAnnounced?: () => Promise<void>;
    mail?: "sent" | "failed" | "unanswered";
  } = {},
) {
  let clock = START.getTime();
  const now = () => new Date(clock);
  const kept = new Map<string, { value: string; expiresAt: Date }>();
  const user: Record<string, unknown> = { id: "u1" };
  if (options.email) Object.assign(user, { securityEmail: options.email, securityEmailVerifiedAt: new Date() });
  let session: Session = { id: "s1", signedInAt: now() };
  let passkeys = Array.from({ length: options.passkeys ?? 1 }, (_, at) => `k${at}`);
  const auth = {
    api: {
      getSession: () => ({
        session: {
          arrived: true,
          expiresAt: new Date(Date.now() + 604_800_000),
          id: session.id,
          createdAt: session.signedInAt,
        },
        user: { ...user },
      }),
    },
    $context: Promise.resolve({
      adapter: {
        findOne: () => null,
        findMany: () => passkeys.map((id) => ({ id })),
        count: () => passkeys.length,
        deleteMany: ({ where }: { where: { field: string; value: unknown }[] }) => {
          const id = where.find((w) => w.field === "identifier")?.value as string;
          const row = kept.get(id);
          const matches = where.every(({ field, value }) => {
            if (field === "expiresAt") return row !== undefined && row.expiresAt.getTime() <= clock;
            return field !== "value" || row?.value === value;
          });
          return row !== undefined && matches ? Number(kept.delete(id)) : 0;
        },
        updateMany: ({ where, update }: { where: { field: string; value: unknown }[]; update: object }) => {
          const id = where.find((w) => w.field === "identifier")?.value as string;
          const row = kept.get(id);
          if (row === undefined || row.value !== where.find((w) => w.field === "value")?.value) return 0;
          kept.set(id, { ...row, ...update });
          return 1;
        },
      },
      internalAdapter: {
        findUserById: (id: string) => (id === user.id ? { ...user } : null),
        findVerificationValue: (key: string) => kept.get(key) ?? null,
        reserveVerificationValue: (row: { identifier: string; value: string; expiresAt: Date }) => {
          if (kept.has(row.identifier)) return false;
          kept.set(row.identifier, row);
          return true;
        },
        consumeVerificationValue: (key: string) => {
          const row = kept.get(key) ?? null;
          kept.delete(key);
          return row;
        },
        createVerificationValue: (row: { identifier: string; value: string; expiresAt: Date }) =>
          void kept.set(row.identifier, row),
      },
    }),
  } as unknown as Auth;
  if (options.confirmed)
    kept.set(`passkey-step-up:s1`, { value: "u1 passkey k0", expiresAt: new Date(Date.now() + 60_000) });
  const announced: { userId: string; sessionId: string }[] = [];
  let announceFails = options.announceFails ?? false;
  const sent: Mail[] = [];
  const unsent: string[] = [];
  const owed: string[] = [];
  let mail = options.mail ?? "sent";
  let held = Promise.resolve();
  let lockDown = false;
  const alone = <T>(_userId: string, work: (lost: AbortSignal) => Promise<T>): Promise<T> => {
    if (lockDown) return Promise.reject(new Error("lock.timeout"));
    const run = held.then(() => work(new AbortController().signal));
    held = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const requests = createDeletionRequests(auth, {
    alone,
    aloneWithWays: (_userId, work) => work(async () => true),
    leaving: async () => false,
    announce: async (userId, sessionId) => {
      await options.beforeAnnounced?.();
      if (announceFails) throw new Error("notice store down");
      announced.push({ userId, sessionId });
    },
    sendMail: async (each) => {
      sent.push(each);
      return mail;
    },
    mailFailed: (warning, result) => void unsent.push(`${warning} ${result}`),
    warningOwed: (warning) => void owed.push(warning),
    now,
  });
  return {
    requests,
    kept,
    announced,
    sent,
    unsent,
    owed,
    mailWorks: () => void (mail = "sent"),
    after: (seconds: number) => void (clock += seconds * 1000),
    signIn: (id: string) => void (session = { id, signedInAt: now() }),
    /** The member's passkeys and security email from now on. */
    ways: (keys: string[], email?: string) => {
      passkeys = keys;
      if (email !== undefined) Object.assign(user, { securityEmail: email, securityEmailVerifiedAt: now() });
    },
    use: (other: Session) => void (session = other),
    as: (userId: string) => void (user.id = userId),
    announceWorks: () => void (announceFails = false),
    lockFails: () => void (lockDown = true),
  };
}

const h = new Headers();
type Requests = ReturnType<typeof world>["requests"];
/** The id of the request pending now. */
const pendingId = async (requests: Requests): Promise<string> => {
  const pending = await requests.current(h);
  return pending === "no_session" ? "none" : (pending.request?.id ?? "none");
};
const cancelNow = async (requests: Requests) => requests.cancel(h, await pendingId(requests));
const erase = async () => "erased";
const waiting = async (requests: Requests) => {
  const now = await requests.current(h);
  return now === "no_session" ? now : now.request;
};

describe("asking to delete without a confirmation", () => {
  test("a deletion request needs a fresh sign-in", async () => {
    const { requests, after, kept } = world();
    after(11 * 60);
    expect(await requests.request(h)).toEqual({ ok: false, reason: "sign_in_again" });
    expect(kept.has(deletionRequestKey("u1"))).toBe(false);
  });

  test("a member who can delete now is told so, and nothing is kept", async () => {
    for (const options of [{ passkeys: 0 }, { confirmed: true }]) {
      const { requests, kept } = world(options);
      expect(await requests.request(h)).toEqual({ ok: false, reason: "not_needed" });
      expect(kept.has(deletionRequestKey("u1"))).toBe(false);
    }
  });

  test("a request answers its deletable-from and lapse times", async () => {
    const { requests } = world();
    const asked = await requests.request(h);
    expect(asked).toEqual({
      ok: true,
      created: true,
      request: {
        id: await pendingId(requests),
        requestedAt: START,
        deletableFrom: new Date(START.getTime() + DELETE_WAIT_S * 1000),
        expiresAt: new Date(START.getTime() + (DELETE_WAIT_S + DELETE_WINDOW_S) * 1000),
      },
    });
    expect(DELETE_WAIT_S).toBe(72 * HOUR_S);
  });

  test("asking again keeps the first request and its clock", async () => {
    const { requests, after, signIn, announced } = world();
    await requests.request(h);
    after(HOUR_S);
    signIn("s2");
    const again = await requests.request(h);
    expect(again.ok && again.created).toBe(false);
    expect(again.ok && again.request.requestedAt).toEqual(START);
    expect(announced).toHaveLength(1);
  });

  test("every session but the asking one gets the notice", async () => {
    const { requests, announced } = world();
    await requests.request(h);
    expect(announced).toEqual([{ userId: "u1", sessionId: "s1" }]);
  });

  test("a notice that cannot be stored keeps no request, and asking again announces it", async () => {
    const { requests, kept, announced, sent, announceWorks } = world({ email: "me@example.com", announceFails: true });
    await expect(requests.request(h)).rejects.toThrow("notice store down");
    expect(kept.has(deletionRequestKey("u1"))).toBe(false);
    expect(sent).toEqual([]);
    announceWorks();
    const again = await requests.request(h);
    expect(again.ok && again.created).toBe(true);
    expect(announced).toEqual([{ userId: "u1", sessionId: "s1" }]);
    expect(sent).toHaveLength(1);
  });

  test("another member neither sees nor cancels the request", async () => {
    const { requests, as, kept } = world();
    await requests.request(h);
    const id = await pendingId(requests);
    as("u2");
    expect(await waiting(requests)).toBeNull();
    expect(await requests.cancel(h, id)).toBe("not_found");
    expect(kept.has(deletionRequestKey("u1"))).toBe(true);
  });

  test("a warning that was not sent is owed, and the same one is sent again while the request waits", async () => {
    const { requests, sent, owed, mailWorks } = world({ email: "me@example.com", mail: "failed" });
    await requests.request(h);
    const [warning = ""] = owed;
    expect(await requests.warnAgain(warning, new AbortController().signal)).toBe("failed");
    mailWorks();
    expect(await requests.warnAgain(warning, new AbortController().signal)).toBe("done");
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual(sent[0]);
    expect(owed).toEqual([warning]);
  });

  test("what is owed for a cancelled request says nothing of the next one, which has its own", async () => {
    for (const next of ["sent", "failed"] as const) {
      const { requests, sent, owed, mailWorks } = world({ email: "me@example.com", mail: "failed" });
      await requests.request(h);
      await cancelNow(requests);
      if (next === "sent") mailWorks();
      await requests.request(h);
      expect(new Set(owed).size).toBe(next === "sent" ? 1 : 2);
      mailWorks();
      sent.length = 0;
      expect(await requests.warnAgain(owed[0] ?? "", new AbortController().signal)).toBe("done");
      expect(sent).toEqual([]);
      if (next === "sent") continue;
      expect(await requests.warnAgain(owed[1] ?? "", new AbortController().signal)).toBe("done");
      expect(sent).toHaveLength(1);
    }
  });

  test("one queued before warnings named their request warns of none", async () => {
    const { requests, sent } = world({ email: "me@example.com" });
    await requests.request(h);
    sent.length = 0;
    for (const queued of ["u1", "u1 ", ""])
      expect(await requests.warnAgain(queued, new AbortController().signal)).toBe("done");
    expect(sent).toEqual([]);
  });

  test("a warning is not repeated for a request that is over, or once more when it may have arrived", async () => {
    const { requests, sent, owed, after } = world({ email: "me@example.com", mail: "unanswered" });
    const again = () => requests.warnAgain(owed.at(-1) ?? "", new AbortController().signal);
    await requests.request(h);
    expect(await again()).toBe("done");
    expect(sent).toHaveLength(2);
    expect(await requests.warnAgain(owed[0]?.replace("u1", "u2") ?? "", new AbortController().signal)).toBe("done");
    expect(sent).toHaveLength(2);
    await cancelNow(requests);
    expect(await again()).toBe("done");
    await requests.request(h);
    sent.length = 0;
    after(DELETE_WAIT_S + DELETE_WINDOW_S + 1);
    expect(await again()).toBe("done");
    expect(sent).toEqual([]);
  });

  test("a warning that was sent is not owed", async () => {
    const { requests, owed } = world({ email: "me@example.com" });
    await requests.request(h);
    expect(owed).toEqual([]);
  });

  test("the security email is told when and until when, and again once deleted", async () => {
    const { requests, sent } = world({ email: "me@example.com" });
    await requests.request(h);
    expect(sent[0]?.to).toBe("me@example.com");
    expect(sent[0]?.text).toContain(utc(DELETE_WAIT_S));
    expect(sent[0]?.text).toContain(utc(DELETE_WAIT_S + DELETE_WINDOW_S));
    await requests.tellDeleted("me@example.com", true);
    await requests.tellDeleted("me@example.com", false);
    expect(sent.map((m) => m.subject)).toEqual([
      "Someone asked to delete your unset account",
      "Your unset account was deleted",
      "The deletion of your unset account has begun",
    ]);
    expect(sent[2]?.text).not.toContain("was deleted");
  });
});

test.each(["failed", "unanswered"] as const)(
  "a warning the mail server %s keeps the request and its notice, is told of, and is sent only once",
  async (mail) => {
    const { requests, announced, sent, unsent } = world({ email: "me@example.com", mail });
    expect(await requests.request(h)).toMatchObject({ ok: true, created: true });
    expect(await requests.request(h)).toMatchObject({ ok: true, created: false });
    expect(announced).toHaveLength(1);
    expect(await cancelNow(requests)).toBe("ok");
    await requests.tellDeleted("me@example.com", true);
    expect(sent).toHaveLength(2);
    expect(unsent).toEqual([`requested ${mail}`, `deleted ${mail}`]);
  },
);

describe("deleting with a request", () => {
  test("deletion before the wait is refused", async () => {
    const { requests, after, signIn, kept } = world();
    await requests.request(h);
    after(71 * HOUR_S);
    signIn("s2");
    expect(await requests.deleteWith(h, erase)).toEqual({ ok: false, reason: "waiting" });
    expect(kept.has(deletionRequestKey("u1"))).toBe(true);
  });

  test("deletion after the wait with a fresh sign-in is allowed, and the request stays for a retry", async () => {
    const { requests, after, signIn, kept } = world({ email: "me@example.com" });
    await requests.request(h);
    after(73 * HOUR_S);
    expect(await requests.deleteWith(h, erase)).toEqual({ ok: false, reason: "sign_in_again" });
    signIn("s2");
    expect(await requests.deleteWith(h, erase)).toEqual({ ok: true, email: "me@example.com", result: "erased" });
    expect(await requests.deleteWith(h, erase)).toEqual({ ok: true, email: "me@example.com", result: "erased" });
    expect(kept.has(deletionRequestKey("u1"))).toBe(true);
  });

  test("a request past its window has lapsed", async () => {
    const { requests, after, signIn } = world();
    await requests.request(h);
    after(DELETE_WAIT_S + DELETE_WINDOW_S + 1);
    signIn("s2");
    expect(await requests.deleteWith(h, erase)).toEqual({ ok: false, reason: "none" });
    expect(await waiting(requests)).toBeNull();
    const fresh = await requests.request(h);
    expect(fresh.ok && fresh.created).toBe(true);
  });

  test("a cancel while a deletion runs waits for it, and does not claim to have stopped it", async () => {
    const { requests, after, signIn, kept } = world();
    await requests.request(h);
    after(73 * HOUR_S);
    signIn("s2");
    let finish = () => {};
    const erasing = requests.deleteWith(h, async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      kept.delete(deletionRequestKey("u1"));
      return "erased";
    });
    await Bun.sleep(0);
    let cancelled: string | undefined;
    const cancelling = cancelNow(requests).then((answer) => (cancelled = answer));
    await Bun.sleep(0);
    expect(cancelled).toBeUndefined();
    finish();
    expect(await erasing).toEqual({ ok: true, email: null, result: "erased" });
    await cancelling;
    expect(cancelled).toBe("not_found");
  });

  test("a cancel that cannot get the lock fails and leaves the request", async () => {
    const { requests, kept, lockFails } = world();
    await requests.request(h);
    lockFails();
    await expect(cancelNow(requests)).rejects.toThrow("lock.timeout");
    expect(kept.has(deletionRequestKey("u1"))).toBe(true);
  });

  test("a cancel names one request, and leaves a newer one", async () => {
    const { requests, after } = world();
    const first = await requests.request(h);
    if (!first.ok) throw new Error("refused");
    expect(await requests.cancel(h, first.request.id)).toBe("ok");
    // Asked again in the same millisecond, and a minute on.
    for (const wait of [0, 60]) {
      after(wait);
      const newer = await requests.request(h);
      if (!newer.ok) throw new Error("refused");
      expect(await requests.cancel(h, first.request.id)).toBe("not_found");
      expect(await waiting(requests)).toEqual(newer.request);
      expect(await requests.cancel(h, newer.request.id)).toBe("ok");
    }
  });

  test("a request whose notice fails takes back only itself, not one made meanwhile", async () => {
    const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let notices = 0;
    const { requests } = world({
      beforeAnnounced: async () => {
        notices += 1;
        if (notices > 1) return;
        reached.resolve();
        await released.promise;
        throw new Error("notice store down");
      },
    });
    const first = requests.request(h);
    await reached.promise;
    expect(await cancelNow(requests)).toBe("ok");
    const second = await requests.request(h);
    if (!second.ok) throw new Error("refused");
    released.resolve();
    await expect(first).rejects.toThrow("notice store down");
    expect(await waiting(requests)).toEqual(second.request);
  });

  test("a cancelled request deletes nothing", async () => {
    const { requests, after, signIn } = world();
    await requests.request(h);
    expect(await cancelNow(requests)).toBe("ok");
    after(73 * HOUR_S);
    signIn("s2");
    expect(await requests.deleteWith(h, erase)).toEqual({ ok: false, reason: "none" });
    expect(await cancelNow(requests)).toBe("not_found");
  });

  test("a pending request shows its times on GET and can be cancelled from any session", async () => {
    const { requests, after, signIn, use } = world();
    const older = { id: "s0", signedInAt: new Date(START.getTime() - 30 * 24 * HOUR_S) };
    signIn("s1");
    const asked = await requests.request(h);
    after(HOUR_S);
    use(older);
    expect(await waiting(requests)).toEqual(asked.ok ? asked.request : null);
    expect(await cancelNow(requests)).toBe("ok");
    expect(await waiting(requests)).toBeNull();
  });
});

/** A member whose deletion began with a request that had waited, and stopped there. */
async function begunByRequest() {
  const on = world();
  const { requests, after, signIn } = on;
  const asked = await requests.request(h);
  if (!asked.ok) throw new Error("refused");
  after(73 * HOUR_S);
  signIn("s2");
  const stopped = await requests.deleteWith(h, async (claim) => [
    claim.begun,
    await claim.commit(),
    await claim.commit(),
  ]);
  const [begun, first, second] = stopped.ok ? stopped.result : [];
  expect(begun).toBe(false);
  expect(first).not.toBeNull();
  expect(second).toBeNull();
  return { ...on, id: asked.request.id, value: (first as { request: string }).request };
}
const DAY_S = 24 * HOUR_S;
const again = async (claim: { begun: boolean; request?: string }) => [claim.begun, claim.request];

describe("a deletion that has begun with a request", () => {
  test("can't be cancelled, and for 30 days takes a fresh sign-in alone", async () => {
    const { requests, after, signIn, id, value } = await begunByRequest();
    expect(await requests.cancel(h, id)).toBe("begun");
    const until = new Date(START.getTime() + (73 * HOUR_S + SIGN_IN_FINISHES_S) * 1000);
    expect(await requests.current(h)).toMatchObject({ request: null, begun: { signInUntil: until } });
    after(SIGN_IN_FINISHES_S - 60);
    expect(await requests.deleteWith(h, again)).toEqual({ ok: false, reason: "sign_in_again" });
    signIn("s3");
    expect(await requests.request(h)).toEqual({ ok: false, reason: "not_needed" });
    const [, ...begun] = value.split(" ");
    const wentOn = [new Date(until.getTime() - 60_000).toISOString(), ...begun].join(" ");
    expect(await requests.deleteWith(h, again)).toMatchObject({ ok: true, result: [true, wentOn] });
    after(60);
    signIn("s4");
    expect(await requests.deleteWith(h, again)).toEqual({ ok: false, reason: "none" });
    expect(await requests.current(h)).toMatchObject({ request: null, begun: { signInUntil: null } });
    expect(await requests.cancel(h, id)).toBe("begun");
  });

  test.each<[string, string[], string?]>([
    ["a passkey more", ["k0", "k1"]],
    ["another passkey in place of the one", ["k1"]],
    ["no passkey", []],
    ["a security email", ["k0"], "me@example.com"],
  ])("with %s takes what every deletion takes, and stays begun", async (_what, keys, email) => {
    const { requests, signIn, ways } = await begunByRequest();
    signIn("s3");
    ways(keys, email);
    expect(await requests.deleteWith(h, again)).toEqual({ ok: false, reason: "none" });
    expect(await requests.current(h)).toMatchObject({ begun: { signInUntil: null } });
    expect(await requests.confirmed(h)).toMatchObject({ begun: true });
  });

  test("past that, can be asked for again: it waits, a cancel leaves it begun, and used it takes a sign-in again", async () => {
    const { requests, after, signIn, announced, id } = await begunByRequest();
    after(40 * DAY_S);
    signIn("s3");
    const asked = await requests.request(h);
    if (!asked.ok) throw new Error("refused");
    expect([asked.created, asked.request.id === id, announced.length]).toEqual([true, false, 2]);
    expect(await requests.deleteWith(h, again)).toEqual({ ok: false, reason: "waiting" });
    expect(await requests.cancel(h, asked.request.id)).toBe("ok");
    expect(await requests.current(h)).toMatchObject({ request: null, begun: { signInUntil: null } });
    expect(await requests.deleteWith(h, again)).toEqual({ ok: false, reason: "none" });
    await requests.request(h);
    after(4 * DAY_S);
    signIn("s4");
    expect(await requests.deleteWith(h, async (claim) => [claim.begun, (await claim.commit()) !== null])).toMatchObject(
      {
        result: [true, true],
      },
    );
    signIn("s5");
    expect(await requests.deleteWith(h, again)).toMatchObject({ ok: true });
  });

  test("a request for it that lapses is none, and leaves it begun", async () => {
    const { requests, after, signIn } = await begunByRequest();
    after(40 * DAY_S);
    signIn("s3");
    await requests.request(h);
    after(DELETE_WAIT_S + DELETE_WINDOW_S);
    signIn("s4");
    expect(await requests.deleteWith(h, again)).toEqual({ ok: false, reason: "none" });
    expect(await requests.current(h)).toMatchObject({ request: null, begun: {} });
    expect(await requests.request(h)).toMatchObject({ ok: true, created: true });
  });

  test("a request for it whose notice fails is taken back, and it stays begun", async () => {
    let fails = false;
    const on = world({
      beforeAnnounced: () => (fails ? Promise.reject(new Error("notice store down")) : Promise.resolve()),
    });
    const claim = await on.requests.confirmed(h);
    if (claim === "no_session") throw new Error(claim);
    await claim.commit();
    fails = true;
    await expect(on.requests.request(h)).rejects.toThrow("notice store down");
    expect(await on.requests.current(h)).toMatchObject({ request: null, begun: {} });
  });
});

describe("a deletion that has begun with a confirmation", () => {
  const begin = async (requests: Requests) => {
    const claim = await requests.confirmed(h);
    if (claim === "no_session") throw new Error(claim);
    expect(await claim.commit()).toEqual({ request: undefined });
    return claim.begun;
  };

  test("is kept for good, lets nobody go on by a sign-in, and beginning again changes nothing", async () => {
    const { requests, after, signIn, kept } = world();
    expect(await begin(requests)).toBe(false);
    const row = kept.get(deletionRequestKey("u1"));
    after(400 * DAY_S);
    signIn("s2");
    expect(await requests.current(h)).toEqual({ request: null, begun: { at: START, signInUntil: null } });
    expect(await requests.deleteWith(h, again)).toEqual({ ok: false, reason: "none" });
    expect(await begin(requests)).toBe(true);
    expect(kept.get(deletionRequestKey("u1"))).toEqual(row as NonNullable<typeof row>);
  });

  test("uses up a request that waits, whose cancel then comes too late", async () => {
    const { requests } = world();
    await requests.request(h);
    const id = await pendingId(requests);
    await begin(requests);
    expect(await requests.cancel(h, id)).toBe("begun");
    expect(await requests.current(h)).toMatchObject({ request: null, begun: { signInUntil: null } });
  });

  test("leaves one that lapsed behind", async () => {
    const { requests, after } = world();
    await requests.request(h);
    after(DELETE_WAIT_S + DELETE_WINDOW_S + 1);
    expect(await begin(requests)).toBe(false);
    expect(await requests.current(h)).toMatchObject({ request: null, begun: { signInUntil: null } });
  });
});
