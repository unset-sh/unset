import { describe, expect, test } from "vitest";
import { changesOf, partOf, SENDERS_PER_PAGE, wasOf } from "./settings-form.ts";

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

test("a form names as many senders as a page has, and one more is of a page from before there were parts", () => {
  const naming = (count: number) =>
    changesOf(
      form(
        Array.from({ length: count }, (_, n): [string, string][] => [
          ["source", `plugin:p${n}`],
          [`was:plugin:p${n}`, "11"],
        ]).flat(),
      ),
    );
  expect(naming(SENDERS_PER_PAGE)).toHaveLength(100);
  expect(naming(SENDERS_PER_PAGE + 1)).toBe("outdated");
});

describe("a list of senders", () => {
  const sendersOf = (editable: number) => [
    { source: "security", locked: true },
    ...Array.from({ length: editable }, (_, n) => ({ source: `s${n + 1}`, locked: false })),
  ];
  const named = (editable: number, at: string | null) => {
    const { sources, part } = partOf(sendersOf(editable), at);
    return { first: sources[0]?.source, last: sources.at(-1)?.source, count: sources.length, part };
  };

  test("that fits on one page is not parted, whatever is asked for", () => {
    expect(named(100, "s100")).toEqual({ first: "security", last: "s100", count: 101, part: null });
  });

  test("is parted by the hundred, and each sender is in one part", () => {
    const parts = ["s1", "s101", "s201"].map((at) => partOf(sendersOf(250), at));
    expect(parts.flatMap(({ sources }) => sources)).toEqual(sendersOf(250));
    expect(parts.map(({ part }) => part)).toEqual([
      { from: 1, to: 100, total: 250, previous: null, next: "s101" },
      { from: 101, to: 200, total: 250, previous: "s1", next: "s201" },
      { from: 201, to: 250, total: 250, previous: "s101", next: null },
    ]);
  });

  test("shows the part a sender is in, and the first for one that is not listed", () => {
    expect(named(250, "s200").part?.from).toBe(101);
    expect(named(250, "gone")).toEqual(named(250, null));
    expect(named(250, "security").part?.from).toBe(1);
  });
});
