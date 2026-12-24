import { beforeEach, describe, expect, test, vi } from "vitest";
import { actions } from "./+page.server.ts";
const { editProfile } = vi.hoisted(() => ({ editProfile: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { editProfile } }) }));
const event = (fields: Record<string, string>) =>
  ({
    locals: { member: { token: "synthetic-session" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.example/settings/profile", {
      method: "POST",
      body: new URLSearchParams(fields),
    }),
  }) as Parameters<NonNullable<typeof actions.default>>[0];
const edits = () => editProfile.mock.calls.map((call): unknown => call[1]);

describe("a profile save sends only the fields the member changed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editProfile.mockResolvedValue({ ok: true });
  });

  test("a changed description leaves the display name as another tab set it", async () => {
    const shown = { cidWas: "opened", displayName: "Alice", displayNameWas: "Alice", descriptionWas: "Old" };
    expect(await actions.default?.(event({ ...shown, description: " New " }))).toEqual({ saved: true });
    expect(edits()).toEqual([{ description: "New", cid: "opened" }]);
  });

  test("an unchanged form sends nothing, and a field with no rendered value is sent", async () => {
    const same = {
      cidWas: "",
      displayName: "Alice ",
      displayNameWas: "Alice",
      description: "Hi",
      descriptionWas: "Hi",
    };
    expect(await actions.default?.(event(same))).toEqual({ saved: true });
    expect(edits()).toEqual([]);
    await actions.default?.(event({ displayName: "Bea", cidWas: "" }));
    expect(edits()).toEqual([{ displayName: "Bea", cid: "" }]);
  });

  test("a text of several lines is unchanged whichever line ends either side has, and a changed one is sent", async () => {
    // A browser sends every field's line ends as CRLF, the hidden ones too; a record another app wrote may hold any.
    for (const descriptionWas of ["One\r\nTwo", "One\nTwo", "One\rTwo"])
      expect(await actions.default?.(event({ cidWas: "a", description: "One\r\nTwo", descriptionWas }))).toEqual({
        saved: true,
      });
    expect(edits()).toEqual([]);
    await actions.default?.(event({ cidWas: "a", description: "One\r\n\r\nTwo", descriptionWas: "One\r\nTwo" }));
    expect(edits()).toEqual([{ description: "One\n\nTwo", cid: "a" }]);
  });

  test("a form that does not say what it showed sends the field, though it is empty", async () => {
    await actions.default?.(event({ cidWas: "a", description: "", descriptionWas: "" }));
    expect(edits()).toEqual([]);
    await actions.default?.(event({ cidWas: "a", description: "" }));
    expect(edits()).toEqual([{ description: "", cid: "a" }]);
  });

  test("an unchanged field is not judged, a changed one is", async () => {
    const long = "a".repeat(65);
    await actions.default?.(
      event({ displayName: long, displayNameWas: long, description: "Hi", descriptionWas: "", cidWas: "" }),
    );
    expect(edits()).toEqual([{ description: "Hi", cid: "" }]);
    expect(await actions.default?.(event({ displayName: long, displayNameWas: "Alice" }))).toMatchObject({
      status: 400,
    });
  });

  test("every field over its limit is named with the limit, not only the first", async () => {
    const answer = await actions.default?.(
      event({ displayName: "a".repeat(65), displayNameWas: "A", description: "b".repeat(257), descriptionWas: "B" }),
    );
    expect(answer).toMatchObject({
      status: 400,
      data: {
        field: "displayName",
        refused: {
          displayName: "Display name is too long. Use up to 64 characters.",
          description: "Description is too long. Use up to 256 characters.",
        },
      },
    });
    expect(edits()).toEqual([]);
  });
});
