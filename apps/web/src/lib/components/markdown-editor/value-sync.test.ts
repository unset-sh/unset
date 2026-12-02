import { describe, expect, test } from "vitest";
import { ValueSync } from "./value-sync.ts";

describe("ValueSync", () => {
  test("an edit the editor reports is passed on and is not written back", () => {
    const sync = new ValueSync("A day.\n");
    expect(sync.fromEditor("A day on the coast.\n")).toBe("A day on the coast.\n");
    expect(sync.needsWrite("A day on the coast.\n")).toBe(false);
  });

  test("Discard writes the opened text in, and the editor's echo does not mark the card changed", () => {
    const sync = new ValueSync("A day.");
    sync.fromEditor("A day, edited.\n");
    expect(sync.needsWrite("A day.")).toBe(true);
    sync.wrote("A day.", "A day.\n");
    expect(sync.fromEditor("A day.\n")).toBeNull();
    expect(sync.needsWrite("A day.")).toBe(false);
  });

  test("an edit after the echo is passed on again", () => {
    const sync = new ValueSync("One");
    sync.wrote("Two", "Two\n");
    expect(sync.fromEditor("Two and more\n")).toBe("Two and more\n");
    expect(sync.needsWrite("Two and more\n")).toBe(false);
  });

  test("words read before the editor's late report are passed on once, and a pending echo is kept", () => {
    const sync = new ValueSync("A day.\n");
    expect(sync.read("A day at sea.\n")).toBe("A day at sea.\n");
    expect(sync.read("A day at sea.\n")).toBeNull();
    expect(sync.fromEditor("A day at sea.\n")).toBe("A day at sea.\n");
    sync.wrote("A day.", "A day.\n");
    expect(sync.read("A day.\n")).toBeNull();
    expect(sync.fromEditor("A day.\n")).toBeNull();
  });
});
