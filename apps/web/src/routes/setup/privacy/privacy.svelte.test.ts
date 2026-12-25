// Setup › Privacy: what it reads, what its page gets and where a save goes on to. Only what backend answers is made up.
import { render, screen } from "@testing-library/svelte";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { actions, load } from "./+page.server.ts";
import Page from "./+page.svelte";

const { accounts } = vi.hoisted(() => ({
  accounts: {
    visibility: vi.fn(),
    preferences: vi.fn(),
    searchChoices: vi.fn(),
    chosen: vi.fn(),
    publicProfile: vi.fn(),
    setVisibility: vi.fn(),
    setPreferences: vi.fn(),
    profile: vi.fn(),
    confirmMethods: vi.fn(),
  },
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));
vi.mock("$app/server", () => ({ getRequestEvent: () => undefined }));

const event = (fields: Record<string, string> = {}) =>
  ({
    locals: { member: { token: "synthetic-session", legal: AGREED_VERSIONS }, deadline: AbortSignal.timeout(5_000) },
    cookies: { get: () => undefined, delete: () => undefined },
    request: new Request("https://unset.example/setup/privacy", { method: "POST", body: new URLSearchParams(fields) }),
  }) as never;
const LISTS = { publicFollows: true, publicFriends: false };

beforeEach(() => {
  vi.resetAllMocks();
  accounts.visibility.mockResolvedValue({ ok: true, visibility: "friends", chosen: true });
  accounts.preferences.mockResolvedValue({
    ok: true,
    preferences: { ...LISTS, friendRequests: "anyone", followerCount: "public", externalContent: "click" },
  });
  accounts.searchChoices.mockResolvedValue({ ok: true, choices: { searchEngines: true, aiSearch: true } });
  accounts.chosen.mockResolvedValue({ ok: true, members: ["did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"] });
  accounts.publicProfile.mockResolvedValue({ ok: true, profile: { displayName: "Bea" } });
});

describe("what the page gets", () => {
  test("is only what it shows: no search choices, and nobody the member picked", async () => {
    expect(await load(event())).toEqual({ visibility: "friends", lists: LISTS, listsError: null, error: null });
    expect(accounts.searchChoices).not.toHaveBeenCalled();
    expect(accounts.chosen).not.toHaveBeenCalled();
    expect(accounts.publicProfile).not.toHaveBeenCalled();
  });

  test("starts at Only me while nobody chose for the page, whatever backend holds for it", async () => {
    accounts.visibility.mockResolvedValue({ ok: true, visibility: "public", chosen: false });
    expect(await load(event())).toMatchObject({ visibility: "only-me" });
    accounts.visibility.mockResolvedValue({ ok: true, visibility: "public", chosen: true });
    expect(await load(event())).toMatchObject({ visibility: "public" });
  });

  test.each([
    ["refused", () => Promise.resolve({ ok: false, code: "privacy.unavailable" })],
    ["unanswered", () => Promise.reject(new Error("down"))],
  ])("keeps the audience when the lists are %s, and says why they are missing", async (_how, answer) => {
    accounts.preferences.mockImplementation(answer);
    expect(await load(event())).toEqual({
      visibility: "friends",
      lists: null,
      listsError: messageOf("privacy.unavailable"),
      error: null,
    });
  });

  test("names the problem when the audience cannot be read", async () => {
    accounts.visibility.mockResolvedValue({ ok: false, code: "privacy.unavailable" });
    expect(await load(event())).toMatchObject({ visibility: null, error: messageOf("privacy.unavailable") });
  });

  test("draws the audience and the two public lists with what each was", async () => {
    const { container } = render(Page, { data: await load(event()), params: {}, form: null } as never);
    const sent = new FormData(container.querySelector("form") as HTMLFormElement);
    expect(Object.fromEntries(sent)).toEqual({
      visibility: "friends",
      publicFollows: "on",
      publicFollowsWas: "true",
      publicFriendsWas: "false",
    });
    expect(screen.getByRole("button", { name: "Save and continue" })).toBeEnabled();
  });
});

describe("a save", () => {
  const save = (fields: Record<string, string> = {}) => actions.visibility(event({ visibility: "friends", ...fields }));

  beforeEach(() => {
    accounts.profile.mockResolvedValue({ ok: true, profile: { displayName: "Bea" } });
    accounts.confirmMethods.mockResolvedValue({
      ok: true,
      methods: { passkeys: 0, authenticator: false, email: null, backupCodes: 0 },
    });
    accounts.setVisibility.mockResolvedValue({ ok: true, visibility: "friends" });
    accounts.setPreferences.mockResolvedValue({ ok: true });
  });

  test("goes on to the next step left, with only the list that changed", async () => {
    const lists = { publicFollowsWas: "true", publicFriends: "on", publicFriendsWas: "true" };
    await expect(save(lists)).rejects.toMatchObject({ status: 303, location: "/setup/passkey" });
    expect(accounts.setPreferences.mock.calls.map((call): unknown => call[1])).toEqual([
      { publicFollows: false, was: { publicFollows: true } },
    ]);
  });

  test("stays while cards could not be moved, and goes on once backend finishes them itself", async () => {
    accounts.setVisibility.mockResolvedValue({ ok: true, visibility: "friends", unmoved: 2 });
    expect(await save()).toMatchObject({ saved: "friends", unmoved: 2, finishing: false });
    accounts.setVisibility.mockResolvedValue({ ok: true, visibility: "friends", unmoved: 2, unfinished: "moving" });
    await expect(save()).rejects.toMatchObject({ status: 303 });
  });

  test("that is refused stays with the reason", async () => {
    accounts.setVisibility.mockResolvedValue({ ok: false, code: "privacy.unavailable" });
    expect(await save()).toMatchObject({ data: { error: messageOf("privacy.unavailable") } });
    expect(await save({ visibility: "everyone" })).toMatchObject({ status: 400 });
  });
});
