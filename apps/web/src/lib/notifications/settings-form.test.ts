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

  test("communities and each community by its group DID are senders the page draws", () => {
    const group = "community:did:plc:gggggggggggggggggggggggg";
    expect(
      changesOf(
        form([
          ["source", "communities"],
          ["was:communities", "11"],
          ["source", group],
          ["was:" + group, "11"],
          ["show:" + group, "on"],
        ]),
      ),
    ).toEqual([
      { source: "communities", show: false, badge: false },
      { source: group, badge: false },
    ]);
    expect(
      changesOf(
        form([
          ["source", "community:did:web:example.com"],
          ["was:community:did:web:example.com", "11"],
        ]),
      ),
    ).toBeNull();
  });

  test("going back to the default sends that and the choice drawn, whatever the boxes say", () => {
    expect(
      changesOf(
        form([
          ["source", "people"],
          ["was:people", "01"],
          ["show:people", "on"],
          ["reset:people", "on"],
        ]),
      ),
    ).toEqual([{ source: "people", reset: true, was: { show: false, badge: true } }]);
  });

  test("the drawn state is two digits", () => {
    expect(wasOf({ show: true, badge: false })).toBe("10");
  });
});
