import { beforeEach, describe, expect, test, vi } from "vitest";
import { POST } from "./+server.ts";
import { AppError } from "#lib/errors/index.ts";
import { ROUTES } from "#lib/server/http/routes.ts";

const { startSignIn, signOut } = vi.hoisted(() => ({ startSignIn: vi.fn(), signOut: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: { UNSET_ENV: "test" } }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { startSignIn, signOut }, log: { info: () => {}, warn: () => {} } }),
}));

const MEMBER = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "synthetic-session" };
const AUTHORIZE = "https://pds.example/oauth/authorize?request_uri=urn%3Aexample";

function event(member: typeof MEMBER | undefined, next = "/settings/notifications") {
  const set = new Map<string, string>();
  const deleted: string[] = [];
  const cookies = {
    set: (name: string, value: string) => void set.set(name, value),
    delete: (name: string) => void deleted.push(name),
  };
  const request = new Request("https://unset.example/login/again", {
    method: "POST",
    body: new URLSearchParams({ next }),
  });
  const run = POST({ request, cookies, locals: { member, deadline: AbortSignal.timeout(5000) } } as never);
  return { run, set, deleted };
}

async function thrown(promise: unknown): Promise<{ status: number; location?: string }> {
  try {
    await promise;
  } catch (caught) {
    return caught as { status: number; location?: string };
  }
  throw new Error("expected a redirect or an error");
}

describe("POST /login/again", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    startSignIn.mockResolvedValue({ ok: true, url: AUTHORIZE });
    signOut.mockResolvedValue("ok");
  });

  test("starts a sign-in for the member's own DID, ends this session and comes back to the page", async () => {
    const { run, set, deleted } = event(MEMBER);
    expect(await thrown(run)).toMatchObject({ status: 303, location: "/login/continue" });
    expect(startSignIn).toHaveBeenCalledWith(MEMBER.did, expect.any(String), expect.anything());
    expect(signOut).toHaveBeenCalledWith(MEMBER.token, expect.anything());
    expect(deleted).toContain("__Host-sid");
    expect(set.get("__Host-login_next")).toBe("/settings/notifications");
  });

  test("a visitor has no session to renew", async () => {
    const { run } = event(undefined);
    expect(await thrown(run)).toMatchObject({ status: 303, location: "/login" });
    expect(startSignIn).not.toHaveBeenCalled();
  });

  test("a refused start keeps the session and says why", async () => {
    startSignIn.mockResolvedValue({ ok: false, code: "login.pds_unreachable" });
    const { run, deleted } = event(MEMBER);
    expect((await thrown(run)).location).toMatch(/^\/login\?/);
    expect(signOut).not.toHaveBeenCalled();
    expect(deleted).not.toContain("__Host-sid");
  });

  test("a session that can't be ended keeps its cookie and sends no browser on", async () => {
    signOut.mockResolvedValue({ ok: false, code: "logout.failed" });
    const { run, set, deleted } = event(MEMBER);
    expect(await thrown(run)).toMatchObject({ status: 503 });
    expect(deleted).not.toContain("__Host-sid");
    expect(set.size).toBe(0);
  });

  test("a sign-out whose answer is lost keeps the cookie and says it is unavailable", async () => {
    signOut.mockRejectedValue(new AppError("service.unavailable"));
    const { run, set, deleted } = event(MEMBER);
    expect(await thrown(run)).toMatchObject({ status: 303, location: "/login?error=service.unavailable" });
    expect(deleted).not.toContain("__Host-sid");
    expect(set.size).toBe(0);
  });

  test("a next that is not a path on this site is dropped", async () => {
    const { run, set } = event(MEMBER, "//evil.example/");
    expect(await thrown(run)).toMatchObject({ status: 303, location: "/login/continue" });
    expect(set.has("__Host-login_next")).toBe(false);
  });

  test("counts per member, so it needs no sign-in key cookie, which expires sooner than a session", () => {
    expect(ROUTES["/login/again"].writeLimit).toBe("signInAgain");
    expect(ROUTES["/login/again"].session).toBe("required");
  });
});
