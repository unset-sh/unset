import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import { choiceFor, communitySource, parseSource, readSettings, sourceOf, withChanges } from "./settings.ts";

const NOW = "2026-12-10T12:00:00.000Z";
const GROUP = "did:plc:gggggggggggggggggggggggg" as Did;
const OTHER_GROUP = "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh" as Did;

describe("notification settings record", () => {
  test("no record means every sender shown and counted", () => {
    expect(readSettings(null).size).toBe(0);
  });

  test("the first entry for a sender wins, and unknown senders are ignored", () => {
    const settings = readSettings({
      notifications: {
        sources: [
          { source: "plugin:notes", show: false },
          { source: "plugin:notes", show: true },
          { source: "security", show: false },
          { source: "PLUGIN:x" },
          { source: "people", badge: false },
        ],
      },
    });
    expect([...settings]).toEqual([
      ["plugin:notes", { show: false, badge: true }],
      ["people", { show: true, badge: false }],
    ]);
  });

  test("a change keeps fields this version does not know, and a choice that equals the default", () => {
    const existing = { other: 1, notifications: { sources: [{ source: "people", show: false }] } };
    const record = withChanges(
      existing,
      [
        { source: "people", show: true },
        { source: "plugin:hello", badge: false },
      ],
      NOW,
    );
    expect(record as unknown).toEqual({
      other: 1,
      $type: "sh.unset.preferences",
      notifications: {
        sources: [
          { source: "people", show: true, badge: true },
          { source: "plugin:hello", show: true, badge: false },
        ],
      },
      updatedAt: NOW,
    });
  });

  test("a change leaves every other entry as it was written, whoever wrote it", () => {
    const theirs = [
      { source: "messages", show: false },
      { source: "plugin:hello", badge: false, sound: "bell" },
      { source: "plugin:notes" },
      { source: "PLUGIN:x", note: 1 },
      { source: "people", show: false, sound: "none" },
    ];
    const changed = withChanges({ notifications: { sources: theirs } }, [{ source: "people", show: true }], NOW);
    expect(changed?.notifications.sources).toEqual([
      ...theirs.slice(0, 4),
      { source: "people", show: true, badge: true, sound: "none" },
    ]);
    expect(
      withChanges({ notifications: { sources: theirs } }, [{ source: "people", reset: true }], NOW)?.notifications
        .sources,
    ).toEqual(theirs.slice(0, 4));
  });

  test("a reset leaves no second entry of that sender to apply instead", () => {
    const twice = {
      notifications: { sources: [{ source: "people" }, { source: "messages" }, { source: "people", show: false }] },
    };
    expect(withChanges(twice, [{ source: "people", reset: true }], NOW)?.notifications.sources).toEqual([
      { source: "messages" },
    ]);
  });

  test("a record that is full takes changes and resets, and no new sender", () => {
    const full = { notifications: { sources: Array.from({ length: 500 }, (_, i) => ({ source: `their-${i}` })) } };
    expect(withChanges(full, [{ source: "people", show: false }], NOW)).toBeNull();
    const own = { notifications: { sources: [...full.notifications.sources.slice(1), { source: "people" }] } };
    expect(withChanges(own, [{ source: "people", show: false }], NOW)?.notifications.sources).toHaveLength(500);
    expect(withChanges(own, [{ source: "people", reset: true }], NOW)?.notifications.sources).toHaveLength(499);
  });

  test("security cannot be changed", () => {
    expect(withChanges(null, [{ source: "security", show: false }], NOW)).toBeNull();
    expect(withChanges(null, [{ source: "messages", show: false }], NOW)).toBeNull();
  });

  test("a reset takes away only that sender's choice", () => {
    const existing = {
      notifications: {
        sources: [
          { source: "plugin:hello", show: false },
          { source: "people", badge: false },
        ],
      },
    };
    expect(withChanges(existing, [{ source: "plugin:hello", reset: true }], NOW)?.notifications.sources).toEqual([
      { source: "people", badge: false },
    ]);
  });

  test("each reason has its sender", () => {
    expect(sourceOf({ reason: "sign_in" })).toBe("security");
    expect(sourceOf({ reason: "chat_key_reset" })).toBe("security");
    expect(sourceOf({ reason: "chat_history_deleted" })).toBe("security");
    expect(sourceOf({ reason: "account_deletion_requested" })).toBe("security");
    expect(sourceOf({ reason: "security_changed" })).toBe("security");
    expect(sourceOf({ reason: "new_follower" })).toBe("people");
    expect(sourceOf({ reason: "plugin", plugin: "hello" })).toBe("plugin:hello");
    expect(sourceOf({ reason: "community_join_request", community: GROUP })).toBe(`community:${GROUP}`);
    expect(sourceOf({ reason: "community_accepted" })).toBe("communities");
  });

  test("a community's own choice wins over the communities one, which wins over the default", () => {
    const settings = readSettings({
      notifications: {
        sources: [
          { source: "communities", show: false },
          { source: communitySource(GROUP), badge: false },
        ],
      },
    });
    expect(choiceFor(settings, communitySource(GROUP))).toEqual({ show: true, badge: false });
    expect(choiceFor(settings, communitySource(OTHER_GROUP))).toEqual({ show: false, badge: true });
    expect(choiceFor(settings, "communities")).toEqual({ show: false, badge: true });
    expect(choiceFor(readSettings(null), communitySource(GROUP))).toEqual({ show: true, badge: true });
  });

  test("a community keeps its own choice whatever all communities say later, until it is reset", () => {
    const own = communitySource(GROUP);
    const hidden = withChanges(
      { notifications: { sources: [{ source: "communities", show: false }] } },
      [{ source: own, show: false }],
      NOW,
    );
    const later = withChanges(hidden, [{ source: "communities", show: true }], NOW);
    expect(choiceFor(readSettings(later), own).show).toBe(false);
    const reset = withChanges(later, [{ source: own, reset: true }], NOW);
    expect(choiceFor(readSettings(reset), own).show).toBe(true);
  });

  test("taking a community off the badge while all communities are hidden leaves it hidden", () => {
    const own = communitySource(GROUP);
    const record = withChanges(
      { notifications: { sources: [{ source: "communities", show: false }] } },
      [{ source: own, badge: false }],
      NOW,
    );
    expect(choiceFor(readSettings(record), own)).toEqual({ show: false, badge: false });
  });

  test("a community sender names a DID that fits the record", () => {
    expect(parseSource("communities")).toBe("communities");
    expect(parseSource(`community:${GROUP}`)).toBe(`community:${GROUP}`);
    expect(parseSource("community:riders.c.unset.test")).toBeNull();
    expect(parseSource(`community:did:web:${"a".repeat(60)}`)).toBeNull();
  });
});
