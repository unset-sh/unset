import { beforeEach, describe, expect, test, vi } from "vitest";
import { actions } from "./+page.server.ts";
const { editProfile } = vi.hoisted(() => ({ editProfile: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { editProfile } }) }));
const event = (fields: Record<string, string> | [string, string][]) =>
  ({
    locals: { member: { token: "synthetic-session" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.example/setup/profile", { method: "POST", body: new URLSearchParams(fields) }),
  }) as Parameters<NonNullable<typeof actions.default>>[0];

describe("the setup profile step needs a name", () => {
  beforeEach(() => vi.clearAllMocks());

  test("a name of only spaces is refused, keeping the bio, and saves nothing", async () => {
    expect(await actions.default?.(event({ displayName: "   ", description: "Hi" }))).toMatchObject({
      status: 400,
      data: { field: "displayName", error: "Enter a display name.", values: { description: "Hi" } },
    });
    expect(editProfile).not.toHaveBeenCalled();
  });

  test("a form without a name, or with two, is refused, keeping the bio, and saves nothing", async () => {
    const kept = [
      ["description", "Hi\r\nthere"],
      ["descriptionWas", "Hi\r\nthere"],
      ["cidWas", "opened"],
    ] as [string, string][];
    for (const names of [
      [],
      [
        ["displayName", "Bea"],
        ["displayName", "Ana"],
      ],
    ] as [string, string][][]) {
      const answer = await actions.default?.(event([...names, ...kept]));
      expect(answer).toMatchObject({
        status: 400,
        data: {
          field: "displayName",
          error: "Enter a display name.",
          values: { description: "Hi\nthere" },
          opened: { cid: "opened" },
        },
      });
    }
    expect(editProfile).not.toHaveBeenCalled();
  });

  test("an unchanged name and bio go on to privacy without a save", async () => {
    const same = {
      displayName: "Bea",
      displayNameWas: "Bea",
      description: "Hi\r\nthere",
      descriptionWas: "Hi\r\nthere",
    };
    await expect(actions.default?.(event({ ...same, cidWas: "opened" }))).rejects.toMatchObject({
      status: 303,
      location: "/setup/privacy",
    });
    expect(editProfile).not.toHaveBeenCalled();
  });

  test("a real name saves and goes on to privacy", async () => {
    editProfile.mockResolvedValue({ ok: true });
    await expect(actions.default?.(event({ displayName: " Bea ", cidWas: "opened" }))).rejects.toMatchObject({
      status: 303,
      location: "/setup/privacy",
    });
    expect(editProfile.mock.calls[0]?.[1]).toEqual({ displayName: "Bea", cid: "opened" });
  });
});
