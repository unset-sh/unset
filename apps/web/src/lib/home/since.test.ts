import { describe, expect, test } from "vitest";
import { since } from "./since.ts";

const entry = (reason: string, seen = false) => ({ reason, seen });

describe("since", () => {
  test("nothing unread among the recent notifications says that, unless some are held back", () => {
    const none = { title: "Recent notifications", lines: [] };
    expect(since({ state: "ready", entries: [entry("follow", true)], heldBack: false }, 0)).toEqual(none);
    expect(since({ state: "ready", entries: [], heldBack: false }, null)).toEqual(none);
    expect(since({ state: "ready", entries: [entry("follow", true)], heldBack: true }, 0)).toBeNull();
  });

  test("unseen entries are grouped by where they came from, messages last", () => {
    const shown = since(
      {
        state: "ready",
        entries: [entry("follow"), entry("plugin"), entry("friend_request"), entry("sign_in", true)],
        heldBack: false,
      },
      2,
    );
    expect(shown).toEqual({
      title: "Recent unread notifications and messages",
      lines: [
        { key: "people", count: 2, text: "2 new from people" },
        { key: "plugins", count: 1, text: "1 from your plugins" },
        { key: "messages", count: 2, text: "2 unread messages" },
      ],
    });
  });

  test("the title names only what the lines show", () => {
    const bell = { state: "ready", heldBack: true } as const;
    expect(since({ ...bell, entries: [entry("sign_in")] }, null)).toMatchObject({
      title: "Recent unread notifications",
      lines: [{ key: "security", text: "1 about your account" }],
    });
    expect(since({ ...bell, entries: [] }, 1)).toMatchObject({
      title: "Unread messages",
      lines: [{ text: "1 unread message" }],
    });
  });

  test("an inbox that could not be read shows nothing", () => {
    expect(since({ state: "unavailable" }, 3)).toBeNull();
  });

  test("Hide counts names where news is without the numbers", () => {
    const shown = since({ state: "ready", entries: [entry("follow"), entry("plugin")], heldBack: false }, 3, true);
    expect(shown).toMatchObject({
      lines: [{ text: "New from people" }, { text: "From your plugins" }, { text: "Unread messages" }],
    });
  });
});
