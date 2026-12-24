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
const edits = () => setPreferences.mock.calls.map((call): unknown => call[1]);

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
    expect(edits()).toEqual([{ followerCount: "friends", was: { followerCount: "public" } }]);
  });

  test("a changed friend-request choice is still sent, and an invalid one never is", async () => {
    const shown = { friendRequestsWas: "anyone", followerCount: "public", followerCountWas: "public" };
    await actions.connections?.(event({ ...shown, friendRequests: "nobody" }));
    expect(await actions.connections?.(event({ ...shown, friendRequests: "everyone" }))).toMatchObject({
      status: 400,
    });
    expect(edits()).toEqual([{ friendRequests: "nobody", was: { friendRequests: "anyone" } }]);
  });

  test("ticking one public list leaves the other as the other tab set it", async () => {
    const stale = { visibility: "public", publicFollowsWas: "false", publicFriendsWas: "false" };
    await actions.visibility?.(event({ ...stale, publicFriends: "on" }));
    await actions.visibility?.(event(stale));
    await actions.visibility?.(event({ visibility: "public", publicFollowsWas: "true", publicFriendsWas: "false" }));
    await actions.visibility?.(event({ visibility: "public", publicFollows: "on" }));
    expect(edits()).toEqual([
      { publicFriends: true, was: { publicFriends: false } },
      { publicFollows: false, was: { publicFollows: true } },
    ]);
  });

  test("a choice saved while a picture is still public says so", async () => {
    setVisibility.mockResolvedValue({ ok: true, visibility: "only-me", picturesPublic: true });
    expect(await actions.visibility?.(event({ visibility: "only-me" }))).toMatchObject({
      picturesPublic: true,
      picturesStay: undefined,
      picturesRetried: false,
    });
    setVisibility.mockResolvedValue({ ok: true, visibility: "only-me", picturesStay: "listed", picturesRetried: true });
    expect(await actions.visibility?.(event({ visibility: "only-me" }))).toMatchObject({
      picturesPublic: false,
      picturesStay: "listed",
    });
  });

  test("a choice saved with its audience copies late is saved, and says so", async () => {
    setVisibility.mockResolvedValue({ ok: true, visibility: "public", late: true });
    expect(await actions.visibility?.(event({ visibility: "public" }))).toMatchObject({ saved: "public", late: true });
  });

  test("content from other sites sends only a changed choice, and never an unknown one", async () => {
    await actions.external?.(event({ externalContent: "always", externalContentWas: "click" }));
    await actions.external?.(event({ externalContent: "never", externalContentWas: "never" }));
    expect(await actions.external?.(event({ externalContent: "sometimes" }))).toMatchObject({ status: 400 });
    expect(edits()).toEqual([{ externalContent: "always", was: { externalContent: "click" } }]);
  });

  test("sensitive pictures send only the labels this tab changed, and never an unknown choice", async () => {
    const was = { nudityWas: "blur", sexualWas: "blur", pornWas: "blur", graphicMediaWas: "blur" };
    const shown = { nudity: "blur", sexual: "blur", porn: "blur", graphicMedia: "blur" };
    expect(await actions.pictures?.(event({ ...was, ...shown, nudity: "show", porn: "hide" }))).toEqual({
      picturesSaved: true,
    });
    expect(await actions.pictures?.(event({ ...was, ...shown }))).toEqual({ picturesSaved: true });
    expect(await actions.pictures?.(event({ ...was, ...shown, sexual: "peek" }))).toMatchObject({ status: 400 });
    expect(edits()).toEqual([
      {
        sensitivePictures: { nudity: "show", porn: "hide" },
        was: { sensitivePictures: { nudity: "blur", porn: "blur" } },
      },
    ]);
  });
});
