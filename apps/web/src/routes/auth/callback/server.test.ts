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
    return Promise.resolve({ ok: true, url: "https://pds.example/oauth/authorize?request_uri=urn%3Aexample" });
  });
  completeSignIn.mockImplementation((query: string, nonce: string) => {
    const did = new URLSearchParams(query).get("state") ?? "";
    if (started.get(did) !== nonce) return Promise.resolve({ ok: false, code: "login.state_mismatch" });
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
    answer: (did: string) =>
      landed(GET({ request: request(`/auth/callback?code=c&state=${did}`), cookies, locals: { deadline } } as never)),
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
