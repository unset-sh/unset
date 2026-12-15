import { describe, expect, test, vi } from "vitest";
import { GET } from "./+server.ts";
const { communityTabPictures } = vi.hoisted(() => ({
  communityTabPictures: vi.fn(),
}));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { communityTabPictures } }),
}));
const GROUP = "did:plc:cccccccccccccccccccccccc";
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const event = (signedIn: boolean, search = "?tab=members") =>
  ({
    params: { actor: "riders.c.unset.test" },
    url: new URL(`https://unset.test/communities/riders.c.unset.test/pictures${search}`),
    locals: {
      member: signedIn ? { token: "session-token" } : undefined,
      deadline: AbortSignal.timeout(5000),
    },
  }) as unknown as Parameters<typeof GET>[0];

describe("a community tab's pictures for the chooser", () => {
  test("lists the tab's pictures under the community's DID, kept by no cache", async () => {
    communityTabPictures.mockResolvedValueOnce({
      ok: true,
      did: GROUP,
      pictures: [{ rkey: "3jzfcijpj2z2b", cid: CID, width: 4, height: 3 }],
    });
    const response = await GET(event(true));
    expect(communityTabPictures).toHaveBeenLastCalledWith(
      "session-token",
      "riders.c.unset.test",
      "members",
      expect.any(AbortSignal),
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      did: GROUP,
      pictures: [
        {
          file: `3jzfcijpj2z2b/${CID}`,
          rkey: "3jzfcijpj2z2b",
          cid: CID,
          width: 4,
          height: 3,
          private: false,
        },
      ],
    });
  });

  test("reads the Admins tab's pictures when asked", async () => {
    communityTabPictures.mockResolvedValueOnce({
      ok: true,
      did: GROUP,
      pictures: [],
    });
    await GET(event(true, "?tab=admins"));
    expect(communityTabPictures).toHaveBeenLastCalledWith(
      "session-token",
      "riders.c.unset.test",
      "admins",
      expect.any(AbortSignal),
    );
  });

  test("a member the host lets edit nothing, and a visitor, are refused", async () => {
    communityTabPictures.mockResolvedValueOnce({
      ok: false,
      code: "community.not_an_editor",
    });
    const refused = await GET(event(true, "?tab=public"));
    expect(refused.status).toBe(403);
    expect(communityTabPictures).toHaveBeenLastCalledWith(
      "session-token",
      "riders.c.unset.test",
      "public",
      expect.any(AbortSignal),
    );
    const calls = communityTabPictures.mock.calls.length;
    expect((await GET(event(false))).status).toBe(401);
    expect(communityTabPictures.mock.calls.length).toBe(calls);
  });
});
