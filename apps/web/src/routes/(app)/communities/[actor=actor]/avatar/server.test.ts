import { describe, expect, test, vi } from "vitest";
import { POST } from "./+server.ts";
const { setCommunityAvatar } = vi.hoisted(() => ({ setCommunityAvatar: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { setCommunityAvatar } }) }));
const DRAFT = "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f";
const event = (signedIn: boolean, draft?: string) => {
  const body = new URLSearchParams(draft === undefined ? {} : { draft });
  return {
    params: { actor: "riders.c.unset.test" },
    request: new Request("https://unset.test/communities/riders.c.unset.test/avatar", { method: "POST", body }),
    locals: { member: signedIn ? { token: "session-token" } : undefined, deadline: AbortSignal.timeout(5000) },
  } as unknown as Parameters<typeof POST>[0];
};

describe("a community's avatar", () => {
  test("a draft becomes it, and no draft takes it away", async () => {
    setCommunityAvatar.mockResolvedValue({ ok: true });
    expect((await POST(event(true, DRAFT))).status).toBe(204);
    expect((await POST(event(true))).status).toBe(204);
    expect(setCommunityAvatar.mock.calls.map((call): unknown[] => call.slice(0, 3))).toEqual([
      ["session-token", "riders.c.unset.test", DRAFT],
      ["session-token", "riders.c.unset.test", null],
    ]);
  });

  test("a member who may not change it, a draft that is no draft, and a visitor are refused", async () => {
    setCommunityAvatar.mockReset();
    setCommunityAvatar.mockResolvedValueOnce({ ok: false, code: "community.settings_forbidden" });
    const forbidden = await POST(event(true, DRAFT));
    expect([forbidden.status, (await forbidden.text()).trim()]).toEqual([403, "community.settings_forbidden"]);
    expect((await POST(event(true, "not-a-draft"))).status).toBe(503);
    expect((await POST(event(false, DRAFT))).status).toBe(401);
    expect(setCommunityAvatar).toHaveBeenCalledTimes(1);
  });
});
