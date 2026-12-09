import { describe, expect, test } from "vitest";
import { since } from "./since.ts";

const entry = (reason: string, seen = false) => ({ reason, seen });

describe("since", () => {
  test("nothing unseen and no unread messages is caught up", () => {
    expect(since({ state: "ready", entries: [entry("follow", true)], count: 0 }, 0)).toEqual({ state: "caught-up" });
    expect(since({ state: "ready", entries: [], count: 0 }, null)).toEqual({ state: "caught-up" });
  });

  test("unseen entries are grouped by where they came from, messages last", () => {
    const shown = since(
      {
        state: "ready",
        entries: [entry("follow"), entry("plugin"), entry("friend_request"), entry("sign_in", true)],
        count: 3,
      },
      2,
    );
    expect(shown).toEqual({
      state: "news",
      lines: [
        { key: "people", count: 2, text: "2 new from people" },
        { key: "plugins", count: 1, text: "1 from your plugins" },
        { key: "messages", count: 2, text: "2 unread messages" },
      ],
      more: false,
    });
  });

  test("more unseen than the bell lists says there is more", () => {
    const shown = since({ state: "ready", entries: [entry("sign_in")], count: 4 }, null);
    expect(shown).toMatchObject({ lines: [{ key: "security", text: "1 about your account" }], more: true });
  });

  test("an inbox that could not be read shows nothing", () => {
    expect(since({ state: "unavailable" }, 3)).toBeNull();
  });

  test("Hide counts names where news is without the numbers", () => {
    const shown = since({ state: "ready", entries: [entry("follow"), entry("plugin")], count: 2 }, 3, true);
    expect(shown).toMatchObject({
      lines: [{ text: "New from people" }, { text: "From your plugins" }, { text: "Unread messages" }],
    });
  });
});
