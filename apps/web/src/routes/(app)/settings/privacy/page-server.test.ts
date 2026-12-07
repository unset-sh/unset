import { beforeEach, describe, expect, test, vi } from "vitest";
import { actions } from "./+page.server.ts";
const { setPreferences, setVisibility } = vi.hoisted(() => ({ setPreferences: vi.fn(), setVisibility: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { setPreferences, setVisibility } }) }));
const event = (fields: Record<string, string>) =>
  ({
    locals: { member: { token: "synthetic-session" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.example/settings/privacy", {
      method: "POST",
      body: new URLSearchParams(fields),
    }),
  }) as Parameters<NonNullable<typeof actions.connections>>[0];
const edits = () => setPreferences.mock.calls.map((call) => call[1]);

describe("a tab opened before another save", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setPreferences.mockResolvedValue({ ok: true });
    setVisibility.mockResolvedValue({ ok: true, visibility: "public" });
  });

  test("changing the follower count leaves friend requests as the other tab set them", async () => {
    const stale = { friendRequests: "anyone", friendRequestsWas: "anyone", followerCountWas: "public" };
    expect(await actions.connections?.(event({ ...stale, followerCount: "friends" }))).toEqual({
      connectionsSaved: true,
    });
    expect(await actions.connections?.(event({ ...stale, followerCount: "public" }))).toEqual({
      connectionsSaved: true,
    });
    expect(edits()).toEqual([{ followerCount: "friends" }]);
  });

  test("a changed friend-request choice is still sent, and an invalid one never is", async () => {
    const shown = { friendRequestsWas: "anyone", followerCount: "public", followerCountWas: "public" };
    await actions.connections?.(event({ ...shown, friendRequests: "nobody" }));
    expect(await actions.connections?.(event({ ...shown, friendRequests: "everyone" }))).toMatchObject({
      status: 400,
    });
    expect(edits()).toEqual([{ friendRequests: "nobody" }]);
  });

  test("ticking one public list leaves the other as the other tab set it", async () => {
    const stale = { visibility: "public", publicFollowsWas: "false", publicFriendsWas: "false" };
    await actions.visibility?.(event({ ...stale, publicFriends: "on" }));
    await actions.visibility?.(event(stale));
    await actions.visibility?.(event({ visibility: "public", publicFollowsWas: "true", publicFriendsWas: "false" }));
    await actions.visibility?.(event({ visibility: "public", publicFollows: "on" }));
    expect(edits()).toEqual([{ publicFriends: true }, { publicFollows: false }]);
  });

  test("the embeds choice is sent only when changed, and an unknown one never is", async () => {
    expect(await actions.embeds?.(event({ embeds: "always", embedsWas: "click" }))).toEqual({ embedsSaved: true });
    expect(await actions.embeds?.(event({ embeds: "click", embedsWas: "click" }))).toEqual({ embedsSaved: true });
    expect(await actions.embeds?.(event({ embeds: "sometimes", embedsWas: "click" }))).toMatchObject({ status: 400 });
    expect(edits()).toEqual([{ embeds: "always" }]);
  });
});
