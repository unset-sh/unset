import { describe, expect, test } from "vitest";
import { changesOf, wasOf } from "./settings-form.ts";

const form = (entries: [string, string][]) => {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
};

describe("notification settings form", () => {
  test("sends only the boxes changed since the page was drawn", () => {
    const changes = changesOf(
      form([
        ["source", "people"],
        ["was:people", "11"],
        ["show:people", "on"],
        ["badge:people", "on"],
        ["source", "plugin:hello"],
        ["was:plugin:hello", "11"],
        ["badge:plugin:hello", "on"],
        ["source", "plugin:notes"],
        ["was:plugin:notes", "10"],
        ["show:plugin:notes", "on"],
        ["badge:plugin:notes", "on"],
      ]),
    );
    expect(changes).toEqual([
      { source: "plugin:hello", show: false },
      { source: "plugin:notes", badge: true },
    ]);
  });

  test("security, or a sender the page did not draw, makes the form invalid", () => {
    expect(
      changesOf(
        form([
          ["source", "security"],
          ["was:security", "11"],
        ]),
      ),
    ).toBeNull();
    expect(changesOf(form([["source", "people"]]))).toBeNull();
  });

  test("the drawn state is two digits", () => {
    expect(wasOf({ show: true, badge: false })).toBe("10");
  });
});
