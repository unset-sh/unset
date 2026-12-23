// Deletion requests over a stand-in Better Auth: the verification table as a map, a clock the test moves, and sessions
// the test picks.
import { describe, expect, test } from "bun:test";
import { DELETE_WAIT_S, DELETE_WINDOW_S } from "../../modules/account/contracts.ts";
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
    mail?: "failed" | "unanswered";
  } = {},
) {
  let clock = START.getTime();
  const now = () => new Date(clock);
  const kept = new Map<string, { value: string; expiresAt: Date }>();
  const user: Record<string, unknown> = { id: "u1" };
  if (options.email) Object.assign(user, { securityEmail: options.email, securityEmailVerifiedAt: new Date() });
  let session: Session = { id: "s1", signedInAt: now() };
  const auth = {
    api: {
      getSession: () => ({ session: { id: session.id, createdAt: session.signedInAt }, user: { ...user } }),
    },
    $context: Promise.resolve({
      adapter: {
        findOne: () => null,
        count: () => options.passkeys ?? 1,
        deleteMany: ({ where }: { where: { field: string; value: unknown }[] }) => {
          const id = where.find((w) => w.field === "identifier")?.value as string;
          if ((kept.get(id)?.expiresAt.getTime() ?? Infinity) <= clock) kept.delete(id);
        },
      },
      internalAdapter: {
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
  if (options.confirmed) kept.set(`passkey-step-up:s1`, { value: "u1", expiresAt: new Date(Date.now() + 60_000) });
  const announced: { userId: string; sessionId: string }[] = [];
  let announceFails = options.announceFails ?? false;
  const sent: Mail[] = [];
  const unsent: string[] = [];
  let held = Promise.resolve();
  let lockDown = false;
  const alone = <T>(_userId: string, work: () => Promise<T>): Promise<T> => {
    if (lockDown) return Promise.reject(new Error("lock.timeout"));
    const run = held.then(work);
    held = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const requests = createDeletionRequests(auth, {
    alone,
    announce: async (userId, sessionId) => {
      if (announceFails) throw new Error("notice store down");
      announced.push({ userId, sessionId });
    },
    sendMail: async (mail) => {
      sent.push(mail);
      return options.mail ?? "sent";
    },
    mailFailed: (warning, result) => void unsent.push(`${warning} ${result}`),
    now,
  });
  return {
    requests,
    kept,
    announced,
    sent,
    unsent,
    after: (seconds: number) => void (clock += seconds * 1000),
    signIn: (id: string) => void (session = { id, signedInAt: now() }),
    use: (other: Session) => void (session = other),
    as: (userId: string) => void (user.id = userId),
    announceWorks: () => void (announceFails = false),
    lockFails: () => void (lockDown = true),
  };
}

const h = new Headers();
const erase = async () => "erased";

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
    as("u2");
    expect(await requests.current(h)).toBeNull();
    expect(await requests.cancel(h)).toBe("not_found");
    expect(kept.has(deletionRequestKey("u1"))).toBe(true);
  });

  test("the security email is told when and until when, and again once deleted", async () => {
    const { requests, sent } = world({ email: "me@example.com" });
    await requests.request(h);
    expect(sent[0]?.to).toBe("me@example.com");
    expect(sent[0]?.text).toContain(utc(DELETE_WAIT_S));
    expect(sent[0]?.text).toContain(utc(DELETE_WAIT_S + DELETE_WINDOW_S));
    await requests.tellDeleted("me@example.com");
    expect(sent.map((m) => m.subject)).toEqual([
      "Someone asked to delete your unset account",
      "Your unset account was deleted",
    ]);
  });
});

test.each(["failed", "unanswered"] as const)(
  "a warning the mail server %s keeps the request and its notice, is told of, and is sent only once",
  async (mail) => {
    const { requests, announced, sent, unsent } = world({ email: "me@example.com", mail });
    expect(await requests.request(h)).toMatchObject({ ok: true, created: true });
    expect(await requests.request(h)).toMatchObject({ ok: true, created: false });
    expect(announced).toHaveLength(1);
    expect(await requests.cancel(h)).toBe("ok");
    await requests.tellDeleted("me@example.com");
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
    expect(await requests.current(h)).toBeNull();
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
    const cancelling = requests.cancel(h).then((answer) => (cancelled = answer));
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
    await expect(requests.cancel(h)).rejects.toThrow("lock.timeout");
    expect(kept.has(deletionRequestKey("u1"))).toBe(true);
  });

  test("a cancelled request deletes nothing", async () => {
    const { requests, after, signIn } = world();
    await requests.request(h);
    expect(await requests.cancel(h)).toBe("ok");
    after(73 * HOUR_S);
    signIn("s2");
    expect(await requests.deleteWith(h, erase)).toEqual({ ok: false, reason: "none" });
    expect(await requests.cancel(h)).toBe("not_found");
  });

  test("a pending request shows its times on GET and can be cancelled from any session", async () => {
    const { requests, after, signIn, use } = world();
    const older = { id: "s0", signedInAt: new Date(START.getTime() - 30 * 24 * HOUR_S) };
    signIn("s1");
    const asked = await requests.request(h);
    after(HOUR_S);
    use(older);
    expect(await requests.current(h)).toEqual(asked.ok ? asked.request : null);
    expect(await requests.cancel(h)).toBe("ok");
    expect(await requests.current(h)).toBeNull();
  });
});
