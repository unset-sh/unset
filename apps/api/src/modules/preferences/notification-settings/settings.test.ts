import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import {
  type Cached,
  choiceFor,
  communitySource,
  createNotificationSettings,
  parseSource,
  readSettings,
  type SettingsStore,
  sourceOf,
  withChanges,
  withoutSource,
} from "./settings.ts";

const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOW = "2026-12-10T12:00:00.000Z";
const GROUP = "did:plc:gggggggggggggggggggggggg" as Did;
const OTHER_GROUP = "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh" as Did;

function fakeStore(initial: unknown = null) {
  let value: unknown = initial;
  let cid = initial === null ? null : "cid-0";
  let version = 0;
  let loads = 0;
  let failing = false;
  const store: SettingsStore = {
    async load() {
      loads += 1;
      if (failing) return { ok: false, failure: "pds_unreachable" };
      return { ok: true, value, cid };
    },
    async saveOver(_did, record, expected) {
      if (expected !== cid) return { ok: false, failure: "conflict" };
      value = record;
      version += 1;
      cid = `cid-${version}`;
      return { ok: true };
    },
  };
  return {
    store,
    get value() {
      return value;
    },
    get loads() {
      return loads;
    },
    fail() {
      failing = true;
    },
    changeElsewhere(next: unknown) {
      value = next;
      version += 1;
      cid = `cid-${version}`;
    },
  };
}

function fakeCache() {
  const map = new Map<Did, Cached>();
  return {
    map,
    cache: {
      get: async (key: Did) => map.get(key) ?? null,
      put: async (key: Did, v: Cached) => void map.set(key, v),
      fill: async (key: Did, v: Cached) => void (map.has(key) || map.set(key, v)),
      drop: async (key: Did) => void map.delete(key),
    },
  };
}

const settingsWith = (store: SettingsStore, cache = fakeCache().cache, watch = async (_did: Did) => {}) =>
  createNotificationSettings({ store, cache, watch, serialize: (_d, work) => work(), now: () => NOW });

describe("notification settings record", () => {
  test("no record means every sender shown and counted", () => {
    expect(readSettings(null).size).toBe(0);
  });

  test("the first entry for a sender wins, and unknown senders are ignored", () => {
    const settings = readSettings({
      sources: [
        { source: "plugin:notes", show: false },
        { source: "plugin:notes", show: true },
        { source: "security", show: false },
        { source: "PLUGIN:x" },
        { source: "people", badge: false },
      ],
    });
    expect([...settings]).toEqual([
      ["plugin:notes", { show: false, badge: true }],
      ["people", { show: true, badge: false }],
    ]);
  });

  test("a change keeps fields this version does not know and drops senders back at the defaults", () => {
    const existing = { other: 1, sources: [{ source: "people", show: false }] };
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
      $type: "sh.unset.notification.settings",
      sources: [{ source: "plugin:hello", show: true, badge: false }],
      updatedAt: NOW,
    });
  });

  test("security cannot be changed", () => {
    expect(withChanges(null, [{ source: "security", show: false }], NOW)).toBeNull();
    expect(withChanges(null, [{ source: "messages", show: false }], NOW)).toBeNull();
  });

  test("removing a plugin drops only its entry", () => {
    const existing = {
      sources: [
        { source: "plugin:hello", show: false },
        { source: "people", badge: false },
      ],
    };
    expect(withoutSource(existing, "plugin:hello", NOW)?.sources).toEqual([
      { source: "people", show: true, badge: false },
    ]);
    expect(withoutSource(existing, "plugin:other", NOW)).toBeNull();
  });

  test("each reason has its sender", () => {
    expect(sourceOf({ reason: "sign_in" })).toBe("security");
    expect(sourceOf({ reason: "chat_key_reset" })).toBe("security");
    expect(sourceOf({ reason: "chat_history_deleted" })).toBe("security");
    expect(sourceOf({ reason: "new_follower" })).toBe("people");
    expect(sourceOf({ reason: "plugin", plugin: "hello" })).toBe("plugin:hello");
    expect(sourceOf({ reason: "community_join_request", community: GROUP })).toBe(`community:${GROUP}`);
    expect(sourceOf({ reason: "community_accepted" })).toBe("communities");
  });

  test("a community's own choice wins over the communities one, which wins over the default", () => {
    const settings = readSettings({
      sources: [
        { source: "communities", show: false },
        { source: communitySource(GROUP), badge: false },
      ],
    });
    expect(choiceFor(settings, communitySource(GROUP))).toEqual({ show: true, badge: false });
    expect(choiceFor(settings, communitySource(OTHER_GROUP))).toEqual({ show: false, badge: true });
    expect(choiceFor(settings, "communities")).toEqual({ show: false, badge: true });
    expect(choiceFor(readSettings(null), communitySource(GROUP))).toEqual({ show: true, badge: true });
  });

  test("a community turned back on under muted communities keeps its entry; one that matches them drops it", () => {
    const muted = withChanges(
      { sources: [{ source: "communities", show: false }] },
      [{ source: communitySource(GROUP), show: true, badge: true }],
      NOW,
    );
    expect(choiceFor(readSettings(muted), communitySource(GROUP))).toEqual({ show: true, badge: true });
    const back = withChanges(muted, [{ source: communitySource(GROUP), show: false }], NOW);
    expect((back as { sources: unknown[] }).sources).toEqual([{ source: "communities", show: false, badge: true }]);
  });

  test("a community sender names a DID that fits the record", () => {
    expect(parseSource("communities")).toBe("communities");
    expect(parseSource(`community:${GROUP}`)).toBe(`community:${GROUP}`);
    expect(parseSource("community:riders.c.unset.test")).toBeNull();
    expect(parseSource(`community:did:web:${"a".repeat(60)}`)).toBeNull();
  });
});

describe("delivery", () => {
  test("a muted plugin's notice is not shown; a badge-off one is shown but not counted", async () => {
    const fake = fakeStore({
      sources: [
        { source: "plugin:quiet", show: false },
        { source: "plugin:calm", badge: false },
      ],
    });
    const settings = settingsWith(fake.store);
    expect(await settings.choose(did, { reason: "plugin", plugin: "quiet" })).toEqual({ show: false, badge: true });
    expect(await settings.choose(did, { reason: "plugin", plugin: "calm" })).toEqual({ show: true, badge: false });
    expect(await settings.choose(did, { reason: "plugin", plugin: "loud" })).toEqual({ show: true, badge: true });
  });

  test("security is delivered even when the record says otherwise", async () => {
    const settings = settingsWith(fakeStore({ sources: [{ source: "security", show: false }] }).store);
    expect(await settings.choose(did, { reason: "sign_in" })).toEqual({ show: true, badge: true });
  });

  test("the space is read once on a miss, then the cache answers", async () => {
    const fake = fakeStore({ sources: [{ source: "people", show: false }] });
    const settings = settingsWith(fake.store);
    await settings.choose(did, { reason: "new_follower" });
    await settings.choose(did, { reason: "new_follower" });
    await settings.choose(did, { reason: "follow_request" });
    expect(fake.loads).toBe(1);
  });

  test("settings that cannot be read deliver everything, and are not read again on each send", async () => {
    const fake = fakeStore({ sources: [{ source: "people", show: false }] });
    fake.fail();
    const settings = settingsWith(fake.store);
    expect(await settings.choose(did, { reason: "new_follower" })).toEqual({ show: true, badge: true });
    expect(await settings.choose(did, { reason: "new_follower" })).toEqual({ show: true, badge: true });
    expect(fake.loads).toBe(1);
  });

  test("a cache that cannot answer delivers without reading the space", async () => {
    const fake = fakeStore({ sources: [{ source: "people", show: false }] });
    const broken = {
      get: async () => {
        throw new Error("down");
      },
      put: async () => undefined,
      fill: async () => undefined,
      drop: async () => undefined,
    };
    const settings = createNotificationSettings({
      store: fake.store,
      cache: broken,
      serialize: (_d, work) => work(),
      watch: async () => {},
      now: () => NOW,
    });
    expect(await settings.choose(did, { reason: "new_follower" })).toEqual({ show: true, badge: true });
    expect(fake.loads).toBe(0);
  });

  test("a save updates the cache, so the next notice follows it without a read", async () => {
    const fake = fakeStore();
    const { cache } = fakeCache();
    const settings = settingsWith(fake.store, cache);
    expect((await settings.edit(did, [{ source: "people", show: false }])).ok).toBe(true);
    const loads = fake.loads;
    expect(await settings.choose(did, { reason: "new_follower" })).toEqual({ show: false, badge: true });
    expect(fake.loads).toBe(loads);
  });

  test("a delivery read that finishes after a save leaves the saved settings cached", async () => {
    const fake = fakeStore();
    const { cache, map } = fakeCache();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: SettingsStore = {
      load: async (key) => {
        const read = await fake.store.load(key);
        await held;
        return read;
      },
      saveOver: fake.store.saveOver.bind(fake.store),
    };
    const delivering = settingsWith(slow, cache).choose(did, { reason: "new_follower" });
    expect((await settingsWith(fake.store, cache).edit(did, [{ source: "people", show: false }])).ok).toBe(true);
    release();
    await delivering;
    const copy = map.get(did);
    expect(copy?.kind === "read" ? copy.settings.get("people") : null).toEqual({ show: false, badge: true });
  });

  test("a read from the space asks its host to report changes; a cached answer does not", async () => {
    const watched: Did[] = [];
    const settings = settingsWith(fakeStore().store, fakeCache().cache, async (key) => void watched.push(key));
    await settings.choose(did, { reason: "new_follower" });
    await settings.choose(did, { reason: "new_follower" });
    expect(watched).toEqual([did]);
    await settings.get(did);
    expect(watched).toEqual([did, did]);
  });

  test("a save asks the host to report changes too", async () => {
    const watched: Did[] = [];
    const settings = settingsWith(fakeStore().store, fakeCache().cache, async (key) => void watched.push(key));
    expect((await settings.edit(did, [{ source: "people", show: false }])).ok).toBe(true);
    expect(watched).toContain(did);
  });

  test("a host that cannot be asked still delivers", async () => {
    const settings = settingsWith(fakeStore({ sources: [{ source: "people", show: false }] }).store, undefined, () =>
      Promise.reject(new Error("down")),
    );
    expect(await settings.choose(did, { reason: "new_follower" })).toEqual({ show: false, badge: true });
  });

  test("a change made elsewhere reaches delivery once the cached copy is dropped", async () => {
    const fake = fakeStore();
    const settings = settingsWith(fake.store);
    expect(await settings.choose(did, { reason: "new_follower" })).toEqual({ show: true, badge: true });
    fake.changeElsewhere({ sources: [{ source: "people", show: false }] });
    await settings.changedElsewhere(did);
    expect(await settings.choose(did, { reason: "new_follower" })).toEqual({ show: false, badge: true });
  });
});

describe("saving", () => {
  test("a save over a record changed since it was read is refused", async () => {
    const fake = fakeStore({ sources: [] });
    const store: SettingsStore = {
      load: fake.store.load.bind(fake.store),
      async saveOver(d, record, cid) {
        fake.changeElsewhere({ sources: [{ source: "people", badge: false }] });
        return fake.store.saveOver(d, record, cid);
      },
    };
    const result = await settingsWith(store).edit(did, [{ source: "plugin:hello", show: false }]);
    expect(result).toEqual({ ok: false, reason: "conflict" });
  });

  test("changing security is refused and nothing is written", async () => {
    const fake = fakeStore();
    const result = await settingsWith(fake.store).edit(did, [{ source: "security", show: false }]);
    expect(result).toEqual({ ok: false, reason: "invalid_request" });
    expect(fake.value).toBeNull();
  });

  test("an unreadable space is reported, not saved over", async () => {
    const fake = fakeStore();
    fake.fail();
    expect(await settingsWith(fake.store).edit(did, [{ source: "people", show: false }])).toEqual({
      ok: false,
      reason: "pds_unreachable",
    });
  });

  test("forgetting a plugin with no entry writes nothing", async () => {
    const fake = fakeStore({ sources: [{ source: "people", show: false }] });
    const before = fake.value;
    expect((await settingsWith(fake.store).forget(did, "plugin:hello")).ok).toBe(true);
    expect(fake.value).toBe(before);
  });
});
