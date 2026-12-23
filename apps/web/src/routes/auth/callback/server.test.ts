// One browser through GET /auth/callback, its cookies kept between requests as a browser keeps them. Backend stands in:
// it signs in the account whose nonce it is given, as the real one does (apps/api, sign-in-replacement).
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GET } from "./+server.ts";
import { POST as startAgain } from "../../login/again/+server.ts";

const { completeSignIn, startSignIn, signOut } = vi.hoisted(() => ({
  completeSignIn: vi.fn(),
  startSignIn: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: { UNSET_ENV: "test" } }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    accounts: { completeSignIn, startSignIn, signOut },
    log: { info: () => {}, warn: () => {} },
  }),
}));

const SESSION = "__Host-sid";
const deadline = AbortSignal.timeout(60_000);

/** A browser with a sign-in started for `did` by `start`, and the server's answer for it brought back by `answer`. */
function browser() {
  const jar = new Map<string, string>();
  const cookies = {
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  };
  /** The nonce each state was started with: what backend seals in it. */
  const started = new Map<string, string>();
  startSignIn.mockImplementation((did: string, nonce: string) => {
    started.set(did, nonce);
    spent.delete(did);
    return Promise.resolve({ ok: true, url: "https://pds.example/oauth/authorize?request_uri=urn%3Aexample" });
  });
  const spent = new Set<string>();
  completeSignIn.mockImplementation((query: string, nonce: string, { held }: { held: string | null }) => {
    const did = new URLSearchParams(query).get("state") ?? "";
    // As backend: a state that is spent or unknown is gone, so nothing can say whose it was.
    if (spent.has(did) || !started.has(did)) return Promise.resolve({ ok: false, code: "login.expired" });
    if (started.get(did) !== nonce) return Promise.resolve({ ok: false, code: "login.state_mismatch" });
    spent.add(did);
    if (held !== null && held.startsWith("session-of-") && held !== `session-of-${did}`)
      return Promise.resolve({ ok: false, code: "login.other_account" });
    return Promise.resolve({ ok: true, token: `session-of-${did}`, expiresAt: "2030-01-01T00:00:00.000Z" });
  });
  const landed = async (run: unknown) => {
    try {
      await run;
    } catch (caught) {
      return (caught as { location: string }).location;
    }
    throw new Error("expected a redirect");
  };
  const request = (path: string, init: RequestInit = {}) =>
    new Request(`https://unset.example${path}`, {
      ...init,
      headers: { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") },
    });
  const callback = (query: string) =>
    landed(GET({ request: request(`/auth/callback${query}`), cookies, locals: { deadline } } as never));
  return {
    jar,
    start: (did: string) =>
      landed(
        startAgain({
          request: request("/login/again", { method: "POST", body: new URLSearchParams() }),
          cookies,
          locals: { member: { did, token: "unused" }, deadline },
        } as never),
      ),
    answer: (did: string) => callback(`?code=c&state=${did}`),
    callback,
  };
}

describe("GET /auth/callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signOut.mockResolvedValue("ok");
  });

  test("two tabs, two accounts, answers the other way round: the later start wins and the late answer touches nothing", async () => {
    const { jar, start, answer } = browser();
    await start("first");
    await start("second");
    expect(await answer("second")).toBe("/setup/continue");
    expect(jar.get(SESSION)).toBe("session-of-second");
    expect(await answer("first")).toBe("/login?error=login.state_mismatch");
    expect(jar.get(SESSION)).toBe("session-of-second");
    expect(signOut).not.toHaveBeenCalled();
  });

  test("the overtaken tab answering first is refused, and the other one still signs in", async () => {
    const { jar, start, answer } = browser();
    await start("first");
    await start("second");
    expect(await answer("first")).toBe("/login?error=login.state_mismatch");
    expect(jar.has(SESSION)).toBe(false);
    expect(await answer("second")).toBe("/setup/continue");
    expect(jar.get(SESSION)).toBe("session-of-second");
  });

  test.each([
    ["one that was used before", "?code=c&state=used"],
    ["one nobody started", "?code=c&state=unknown"],
    ["one without a query", ""],
    ["one with an oversized query", `?state=${"x".repeat(5_000)}`],
  ])("an answer that is not the waiting sign-in's leaves it waiting: %s", async (_name, query) => {
    const { jar, start, answer, callback } = browser();
    await start("used");
    await answer("used");
    await start("waiting");
    expect(await callback(query)).toBe("/login?error=login.expired");
    expect(jar.get(SESSION)).toBe("session-of-used");
    jar.delete(SESSION);
    expect(await answer("waiting")).toBe("/setup/continue");
    expect(jar.get(SESSION)).toBe("session-of-waiting");
  });

  test("the same answer twice at once signs in once, and the sign-in started since is then another account's", async () => {
    const { jar, start, answer } = browser();
    await start("first");
    const both = [answer("first"), answer("first")];
    await start("second");
    expect((await Promise.all(both)).sort()).toEqual(["/login?error=login.expired", "/setup/continue"]);
    expect(await answer("second")).toBe("/login?error=login.other_account");
    expect(jar.get(SESSION)).toBe("session-of-first");
  });

  test.each([
    ["signs in", undefined, "session-of-first", "/login?error=login.other_account", "session-of-first"],
    ["is refused", { ok: false, code: "login.consent_denied" }, undefined, "/setup/continue", "session-of-second"],
  ])(
    "an answer under way that %s after another account's sign-in started: the browser keeps whoever got in first",
    async (_name, held, session, lands, kept) => {
      const { jar, start, answer } = browser();
      await start("first");
      const go = Promise.withResolvers<void>();
      const result = held ?? { ok: true, token: "session-of-first", expiresAt: "2030-01-01T00:00:00.000Z" };
      completeSignIn.mockImplementationOnce(() => go.promise.then(() => result));
      const late = answer("first");
      await start("second");
      go.resolve();
      await late;
      expect(jar.get(SESSION)).toBe(session);
      expect(await answer("second")).toBe(lands);
      expect(jar.get(SESSION)).toBe(kept);
      expect(signOut).not.toHaveBeenCalled();
    },
  );

  test("two answers under way: the browser keeps the session of whichever came back last", async () => {
    // Accepted: the server cannot recall an answer. What a page then does is held to the account it was made for.
    const { jar, start, answer } = browser();
    await start("first");
    const go = Promise.withResolvers<void>();
    completeSignIn.mockImplementationOnce(() =>
      go.promise.then(() => ({ ok: true, token: "session-of-first", expiresAt: "2030-01-01T00:00:00.000Z" })),
    );
    const late = answer("first");
    await start("second");
    expect(await answer("second")).toBe("/setup/continue");
    expect(jar.get(SESSION)).toBe("session-of-second");
    go.resolve();
    expect(await late).toBe("/setup/continue");
    expect(jar.get(SESSION)).toBe("session-of-first");
  });

  test("signing in again: a refusal keeps the session, a new sign-in replaces and ends it", async () => {
    const { jar, start, answer } = browser();
    jar.set(SESSION, "session-before");
    await start("member");
    completeSignIn.mockResolvedValueOnce({ ok: false, code: "login.consent_denied" });
    expect(await answer("member")).toBe("/login?error=login.consent_denied");
    expect(jar.get(SESSION)).toBe("session-before");
    expect(signOut).not.toHaveBeenCalled();

    await start("member");
    expect(await answer("member")).toBe("/setup/continue");
    expect(jar.get(SESSION)).toBe("session-of-member");
    expect(signOut).toHaveBeenCalledWith("session-before", expect.anything());
  });
});
