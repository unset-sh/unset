// The keyboard shortcuts' go-to sequences and the list the shortcuts dialog shows.
import { describe, expect, test } from "vitest";
import { goKey, goPending, goStep, shortcutGroups, spokenKey } from "./shortcuts.ts";

describe("go-to sequences", () => {
  test("G then a letter names its page, in either case", () => {
    const started = goStep(false, "g");
    expect(started).toEqual({ started: true });
    expect(goStep(started.started, "P")).toEqual({ target: "page", started: false });
    expect(goStep(true, "s")).toEqual({ target: "settings", started: false });
  });

  test("any other key ends the sequence, and a letter alone goes nowhere", () => {
    expect(goStep(true, "x")).toEqual({ started: false });
    expect(goStep(false, "h")).toEqual({ started: false });
  });
});

describe("the shortcuts list", () => {
  test("a visitor gets no member page or editor shortcut", () => {
    const groups = shortcutGroups("Ctrl", false);
    expect(groups.map((group) => group.heading)).toEqual(["Everywhere", "Go to"]);
    expect(groups[1]?.shortcuts.map((shortcut) => shortcut.keys.join(" "))).toEqual(["G H", "G E"]);
  });

  test("a member gets every go-to and the editor's keys, named with this device's modifier", () => {
    const groups = shortcutGroups("⌘", true);
    expect(groups.map((group) => group.heading)).toEqual(["Everywhere", "Go to", "Editing your page"]);
    expect(groups[0]?.shortcuts[0]?.keys).toEqual(["⌘", "K"]);
    expect(groups[1]?.shortcuts).toHaveLength(7);
  });
});

describe("the go-to sequence across key presses", () => {
  test("G marks a sequence pending until its letter comes", () => {
    expect(goKey("g")).toBeUndefined();
    expect(goPending()).toBe(true);
    expect(goKey("e")).toBe("explore");
    expect(goPending()).toBe(false);
  });
});

test("symbol keys are named for screen readers and letters stay as they are", () => {
  expect(["⌘", "K", "/", "?", "Esc", "Arrows"].map(spokenKey)).toEqual([
    "Command",
    "K",
    "Slash",
    "Question mark",
    "Escape",
    "arrow keys",
  ]);
});
