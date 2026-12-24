import { beforeEach, describe, expect, test, vi } from "vitest";
import { POST } from "./+server.ts";
const RIDERS = "did:plc:cccccccccccccccccccccccc";
const { setCommunityAvatar, community } = vi.hoisted(() => ({ setCommunityAvatar: vi.fn(), community: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { setCommunityAvatar, community } }) }));
beforeEach(() => {
  community.mockReset();
  community.mockResolvedValue({ ok: true, community: { did: RIDERS, handle: "riders.c.unset.test" } });
});
const DRAFT = "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f";
const event = (signedIn: boolean, draft?: string, ...versions: string[]) => {
  const body = new URLSearchParams({
    ...(draft === undefined ? {} : { draft }),
  });
  for (const cid of versions) body.append("cid", cid);
  return {
    params: { actor: "riders.c.unset.test" },
    url: new URL(`https://unset.test/communities/riders.c.unset.test/avatar?community=${RIDERS}`),
    request: new Request("https://unset.test/communities/riders.c.unset.test/avatar", { method: "POST", body }),
    locals: { member: signedIn ? { token: "session-token" } : undefined, deadline: AbortSignal.timeout(5000) },
  } as unknown as Parameters<typeof POST>[0];
};

describe("a community's avatar", () => {
  test("a draft becomes it, and no draft takes it away, over the version named", async () => {
    setCommunityAvatar.mockResolvedValue({ ok: true });
    expect((await POST(event(true, DRAFT, "about-1"))).status).toBe(204);
    expect((await POST(event(true, undefined, "about-2"))).status).toBe(204);
    expect(setCommunityAvatar.mock.calls.map((call): unknown[] => call.slice(0, 3))).toEqual([
      ["session-token", RIDERS, { draft: DRAFT, cid: "about-1" }],
      ["session-token", RIDERS, { draft: null, cid: "about-2" }],
    ]);
  });

  test("a picture reaches the community its page showed, or none", async () => {
    setCommunityAvatar.mockReset();
    // Two communities with nothing written about them have the same version: none.
    const moved = { ok: true, community: { did: "did:plc:dddddddddddddddddddddddd", handle: "riders.c.unset.test" } };
    for (const [now, status, code] of [
      [moved, 409, "community.moved"],
      [{ ok: false, code: "http.not_found" }, 404, "http.not_found"],
      [{ ok: false, code: "community.unreachable" }, 503, "community.unreachable"],
    ] as const) {
      community.mockResolvedValue(now);
      for (const draft of [DRAFT, undefined]) {
        const refused = await POST(event(true, draft, ""));
        expect([refused.status, (await refused.text()).trim()]).toEqual([status, code]);
      }
    }
    expect(setCommunityAvatar).not.toHaveBeenCalled();
  });

  test("no version named, or two, is a conflict, and nothing is changed", async () => {
    setCommunityAvatar.mockReset();
    for (const versions of [[], ["", ""]])
      for (const draft of [DRAFT, undefined]) {
        const unnamed = await POST(event(true, draft, ...versions));
        expect([unnamed.status, (await unnamed.text()).trim()]).toEqual([409, "profile.conflict"]);
      }
    expect(setCommunityAvatar).not.toHaveBeenCalled();
  });

  test("a member who may not change it, a draft that is no draft, and a visitor are refused", async () => {
    setCommunityAvatar.mockReset();
    setCommunityAvatar.mockResolvedValueOnce({ ok: false, code: "community.settings_forbidden" });
    const forbidden = await POST(event(true, DRAFT, "about-1"));
    expect([forbidden.status, (await forbidden.text()).trim()]).toEqual([403, "community.settings_forbidden"]);
    setCommunityAvatar.mockResolvedValueOnce({ ok: false, code: "profile.conflict" });
    const late = await POST(event(true, DRAFT, "about-1"));
    expect([late.status, (await late.text()).trim()]).toEqual([409, "profile.conflict"]);
    expect((await POST(event(true, "not-a-draft"))).status).toBe(503);
    expect((await POST(event(false, DRAFT))).status).toBe(401);
    expect(setCommunityAvatar).toHaveBeenCalledTimes(2);
  });
});
