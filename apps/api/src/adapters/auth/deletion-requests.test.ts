// Deletion requests over a stand-in Better Auth: the verification table as a map, a clock the test moves, and sessions
// the test picks.
import { describe, expect, test } from "bun:test";
import { DELETE_WAIT_S, DELETE_WINDOW_S } from "../../modules/account/contracts.ts";
import type { Mail } from "../mail/index.ts";
import { type Auth, deletionRequestKey } from "./better-auth.ts";
import { createDeletionRequests } from "./deletion-requests.ts";

const HOUR_S = 60 * 60;
const START = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const utc = (offsetS: number) =>
  `${new Date(START.getTime() + offsetS * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

type Session = { id: string; signedInAt: Date };

function world(options: { passkeys?: number; email?: string; confirmed?: boolean } = {}) {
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
  const announced: { userId: string; sentAt: Date }[] = [];
  const sent: Mail[] = [];
  const requests = createDeletionRequests(auth, {
    announce: async (userId, sentAt) => void announced.push({ userId, sentAt }),
    sendMail: async (mail) => {
      sent.push(mail);
      return "sent";
    },
    now,
  });
  return {
    requests,
    kept,
    announced,
    sent,
    after: (seconds: number) => void (clock += seconds * 1000),
    signIn: (id: string) => void (session = { id, signedInAt: now() }),
    use: (other: Session) => void (session = other),
  };
}

const h = new Headers();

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

  test("other sessions get the notice, sent as of the asking session's sign-in", async () => {
    const { requests, announced } = world();
    await requests.request(h);
    expect(announced).toEqual([{ userId: "u1", sentAt: START }]);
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

describe("deleting with a request", () => {
  test("deletion before the wait is refused", async () => {
    const { requests, after, signIn, kept } = world();
    await requests.request(h);
    after(71 * HOUR_S);
    signIn("s2");
    expect(await requests.take(h)).toEqual({ ok: false, reason: "waiting" });
    expect(kept.has(deletionRequestKey("u1"))).toBe(true);
  });

  test("deletion after the wait with a fresh sign-in succeeds and uses the request up", async () => {
    const { requests, after, signIn } = world({ email: "me@example.com" });
    await requests.request(h);
    after(73 * HOUR_S);
    expect(await requests.take(h)).toEqual({ ok: false, reason: "sign_in_again" });
    signIn("s2");
    expect(await requests.take(h)).toEqual({ ok: true, email: "me@example.com" });
    expect(await requests.take(h)).toEqual({ ok: false, reason: "none" });
    expect(await requests.current(h)).toBeNull();
  });

  test("a request past its window has lapsed", async () => {
    const { requests, after, signIn } = world();
    await requests.request(h);
    after(DELETE_WAIT_S + DELETE_WINDOW_S + 1);
    signIn("s2");
    expect(await requests.take(h)).toEqual({ ok: false, reason: "none" });
    expect(await requests.current(h)).toBeNull();
    const fresh = await requests.request(h);
    expect(fresh.ok && fresh.created).toBe(true);
  });

  test("a cancelled request deletes nothing", async () => {
    const { requests, after, signIn } = world();
    await requests.request(h);
    expect(await requests.cancel(h)).toBe("ok");
    after(73 * HOUR_S);
    signIn("s2");
    expect(await requests.take(h)).toEqual({ ok: false, reason: "none" });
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
