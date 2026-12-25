// Plugins' values in the member's own data server: what a plugin may still write after its permission or its values
// went, whose value is whose, and that a list or a deletion never says it is complete when it is not.
import { describe, expect, spyOn, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { MAX_DATA_BYTES } from "./broker.ts";
import {
  createSpaceValues,
  MAX_EXPORTED_SPACES,
  MAX_KEPT_SPACES,
  pluginOf,
  spaceKeyOf,
  type Writer,
} from "./space-values.ts";
import { memoryDeletions, memorySpaces } from "./test-ports.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const NOTES = { author: "did:web:example.com", name: "notes" };
const NOTES_KEY = "notes:did:web:example.com";
const always = () => Promise.resolve(true);

function setup() {
  const memory = memorySpaces();
  const { deletions, marked } = memoryDeletions();
  const counted: Writer[] = [];
  const limit = { plugins: Infinity, member: Infinity };
  const values = createSpaceValues({
    spaces: memory.spaces,
    deletions,
    countWrite: (_member, writer) => {
      counted.push(writer);
      limit[writer] -= 1;
      return Promise.resolve(limit[writer] >= 0);
    },
  });
  /** Runs `work` right before the next change is sent, as another process's would. */
  const before = (work: () => Promise<unknown>) => {
    const { change } = memory.spaces;
    Object.assign(memory.spaces, {
      change: async (...args: Parameters<typeof change>) => {
        Object.assign(memory.spaces, { change });
        await work();
        return change(...args);
      },
    });
  };
  // `state` is the memory's here; the values' own is asked as `stateOf`.
  return { ...values, ...memory, stateOf: values.state, deletions, marked, counted, limit, before };
}

describe("a write", () => {
  test("is kept under its plugin's name and author, apart from every other plugin's", async () => {
    const { store } = setup();
    const others = [
      { ...NOTES, name: "feed" },
      { ...NOTES, author: "did:web:other.example" },
    ];
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    for (const other of others) {
      expect(await store.read(ME, other, "k")).toBeUndefined();
      await store.write(ME, other, "k", { n: 2 }, always);
    }
    expect(await store.read(ME, NOTES, "k")).toEqual({ n: 1 });
  });

  test("is not sent when the plugin may no longer, asked after the fence was read", async () => {
    const { store, spaces, held } = setup();
    const asked: string[] = [];
    const { open } = spaces;
    Object.assign(spaces, { open: (...args: Parameters<typeof open>) => (asked.push("fence"), open(...args)) });
    const allowed = () => (asked.push("allowed"), Promise.resolve(false));
    expect(await store.write(ME, NOTES, "k", { n: 1 }, allowed)).toBe("denied");
    expect(asked).toEqual(["fence", "allowed"]);
    expect(held.get(`${ME}/${NOTES_KEY}`)?.values.size).toBe(0);
  });

  test("whose values are deleted while it is under way leaves nothing", async () => {
    const setUp = setup();
    await setUp.store.write(ME, NOTES, "k", { n: 1 }, always);
    let may = true;
    setUp.before(async () => {
      may = false;
      expect(await setUp.delete(asUser(ME), NOTES_KEY)).toBe("deleted");
    });
    expect(await setUp.store.write(ME, NOTES, "k", { n: 2 }, () => Promise.resolve(may))).toBe("denied");
    expect((await setUp.kept(ME)).kept).toEqual([]);
  });

  test("another write came before is tried once more on what that one left, and then given up", async () => {
    const { store, spaces, before, counted } = setup();
    const other = (rkey: string) => async () => {
      const { fence } = await spaces.open(ME, NOTES_KEY);
      await spaces.change(ME, NOTES_KEY, fence, [{ op: "put", rkey, value: { other: rkey }, held: false }]);
    };
    before(other("k.first"));
    expect(await store.write(ME, NOTES, "k", { n: 1 }, always)).toBe("ok");
    expect(await store.read(ME, NOTES, "first")).toEqual({ other: "k.first" });
    before(async () => {
      await other("k.second")();
      before(other("k.third"));
    });
    expect(await store.write(ME, NOTES, "k", { n: 2 }, always).catch((e: Error) => e.message)).toContain(
      "other writes came first",
    );
    expect(await store.read(ME, NOTES, "k")).toEqual({ n: 1 });
    // Every try is counted: each one costs the member's data server.
    expect(counted).toHaveLength(4);
  });

  test("past the member's limit, or past what a plugin may keep, is refused and not sent", async () => {
    const { store, limit } = setup();
    limit.plugins = 1;
    expect(await store.write(ME, NOTES, "k", { n: 1 }, always)).toBe("ok");
    expect(await store.write(ME, { ...NOTES, name: "feed" }, "k", { n: 1 }, always)).toBe("rate_limited");
    expect(await store.write(ME, NOTES, "big", { text: "a".repeat(MAX_DATA_BYTES) }, always)).toBe("too_large");
    expect(await store.read(ME, NOTES, "big")).toBeUndefined();
  });

  test("of the options the member chose has a count of its own, which plugins cannot use up", async () => {
    const { store, limit, counted } = setup();
    limit.plugins = 0;
    limit.member = 1;
    expect(await store.write(ME, NOTES, "k", { n: 1 }, always)).toBe("rate_limited");
    expect(await store.write(ME, NOTES, "$settings", { quiet: true }, always)).toBe("ok");
    expect(await store.write(ME, NOTES, "$settings", { quiet: false }, always)).toBe("rate_limited");
    expect(counted).toEqual(["plugins", "member", "member"]);
  });

  test("of the plugin's own can never name the options the member chose", async () => {
    const { store, held } = setup();
    await store.write(ME, NOTES, "settings", { mine: true }, always);
    await store.write(ME, NOTES, "$settings", { chosen: true }, always);
    expect([...(held.get(`${ME}/${NOTES_KEY}`)?.values ?? [])]).toEqual([
      ["k.settings", { mine: true }],
      ["settings", { chosen: true }],
    ]);
  });
});

describe("what is kept", () => {
  test("is listed for removed plugins and for a space no plugin of ours has, which is given to none", async () => {
    const { store, spaces, kept } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    await store.write(ME, { ...NOTES, name: "gone" }, "k", { n: 2 }, always);
    const { fence } = await spaces.open(ME, "Odd key");
    await spaces.change(ME, "Odd key", fence, [{ op: "put", rkey: "x", value: { n: 1 }, held: false }]);
    await spaces.open(ME, "empty:did:web:example.com");
    expect((await kept(ME)).kept).toEqual([
      {
        key: "gone:did:web:example.com",
        plugin: { ...NOTES, name: "gone" },
        deleting: false,
        values: { "k.k": { n: 2 } },
      },
      { key: NOTES_KEY, plugin: NOTES, deleting: false, values: { "k.k": { n: 1 } } },
      { key: "Odd key", plugin: null, deleting: false, values: { x: { n: 1 } } },
    ]);
  });

  describe("on a data server that lists more spaces than plugins could have", () => {
    const [odd, ours] = [(n: number) => `Odd ${n}`, (n: number) => `p${n}:did:web:example.com`];
    const listed = (keys: readonly string[], value: object = { n: 1 }) => {
      const { spaces, deletions, kept } = setup();
      const reading = { now: 0, most: 0, all: [] as string[] };
      Object.assign(spaces, {
        keys: () => Promise.resolve(keys),
        read: async (_member: Did, key: string) => {
          reading.all.push(key);
          reading.most = Math.max(reading.most, (reading.now += 1));
          await Bun.sleep(0);
          reading.now -= 1;
          return { fence: 1, values: new Map([["k.a", value]]) };
        },
      });
      return { kept, reading, deletions };
    };
    const many = (name: (n: number) => string, count: number) => Array.from({ length: count }, (_, n) => name(n));

    test("few are read at once, no more than the most, and it says that there are more", async () => {
      const { kept, reading } = listed([...many(odd, 9_990), ...many(ours, 10)]);
      const found = await kept(ME);
      expect(found.more).toBe(true);
      expect(found.kept).toHaveLength(MAX_EXPORTED_SPACES);
      expect(reading.all).toHaveLength(MAX_EXPORTED_SPACES);
      expect(reading.most).toBeLessThanOrEqual(4);
      // Those of plugins are never the ones left out for others.
      expect(found.kept.slice(0, 10).map(({ key }) => key)).toEqual(many(ours, 10));
    });

    test("unfinished deletions come first, then those of plugins, then the others, each once and by their keys", async () => {
      const { kept, deletions } = listed([odd(1), ours(1), odd(2), ours(2), ours(3), ours(1)]);
      await deletions.begin(asUser(ME), odd(2));
      await deletions.begin(asUser(ME), ours(3));
      const found = await kept(ME);
      expect(found.kept.map(({ key }) => key)).toEqual([ours(3), odd(2), ours(1), ours(2), odd(1)]);
      expect(found.more).toBe(false);
    });

    test("exactly the most are all of them", async () => {
      const { kept } = listed(many(ours, MAX_EXPORTED_SPACES));
      expect(await kept(ME)).toMatchObject({ more: false, kept: { length: MAX_EXPORTED_SPACES } });
    });

    test("no more is read once what was read fills the memory it may take", async () => {
      const { kept, reading } = listed(many(ours, 50), { text: "a".repeat(5 * 1024 * 1024) });
      expect(await kept(ME)).toMatchObject({ more: true, kept: { length: 4 } });
      expect(reading.all).toHaveLength(4);
    });

    test("that memory is counted in bytes, not in characters", async () => {
      const { kept, reading } = listed(many(ours, 50), { text: "界".repeat(1.5 * 1024 * 1024) });
      expect(await kept(ME)).toMatchObject({ more: true, kept: { length: 4 } });
      expect(reading.all).toHaveLength(4);
    });

    test("none is begun after 14 seconds, and it says that there are more", async () => {
      const { kept, reading } = listed(many(ours, 50));
      // Four take 7 seconds.
      const clock = spyOn(performance, "now").mockImplementation(() => reading.all.length * 1_750);
      try {
        expect(await kept(ME)).toMatchObject({ more: true, kept: { length: 8 } });
      } finally {
        clock.mockRestore();
      }
      expect(reading.all).toHaveLength(8);
    });

    test("all of them are all, however long the last took", async () => {
      const { kept, reading } = listed(many(ours, 4));
      const clock = spyOn(performance, "now").mockImplementation(() => reading.all.length * 7_000);
      try {
        expect(await kept(ME)).toMatchObject({ more: false, kept: { length: 4 } });
      } finally {
        clock.mockRestore();
      }
    });

    test("the list in Settings throws, and answers no part, when they are not looked at in time", async () => {
      const { spaces, listed: inSettings } = setup();
      let looked = 0;
      Object.assign(spaces, {
        keys: () => Promise.resolve(many(ours, 50)),
        readKeys: () => {
          looked += 1;
          return Promise.resolve({ fence: 1, keys: new Set(["k.a"]) });
        },
      });
      const clock = spyOn(performance, "now").mockImplementation(() => looked * 2_000);
      try {
        expect(await inSettings(ME).catch((error: Error) => error.message)).toContain("not all read in time");
      } finally {
        clock.mockRestore();
      }
      expect(looked).toBeLessThan(20);
    });
  });

  describe("in more spaces than one answer looks at", () => {
    const key = (name: string) => `${name}:did:web:example.com`;
    const many = (count: number) => Array.from({ length: count }, (_, n) => key(`p${String(n).padStart(3, "0")}`));
    /** A space for each of `keys`, emptied unless `full` names it. */
    const withSpaces = async (keys: readonly string[], full: readonly string[] = keys) => {
      const setUp = setup();
      const put = async (at: string) => {
        const { fence } = await setUp.spaces.open(ME, at);
        if (full.includes(at))
          await setUp.spaces.change(ME, at, fence, [{ op: "put", rkey: "k.k", value: { n: 1 }, held: false }]);
      };
      for (const at of keys) await put(at);
      /** Every part of the list, one asked for with what the one before gave; `between` runs after each. */
      const parts = async (between: (part: number) => Promise<unknown> = always) => {
        const all: string[][] = [];
        for (let after: string | undefined; ;) {
          const { listed, next } = await setUp.listed(ME, after);
          all.push(listed.map((each) => each.key));
          if (next === undefined) return all;
          after = next;
          await between(all.length);
          if (all.length > 10) throw new Error("the list does not end");
        }
      };
      return { ...setUp, put, parts };
    };
    const last = key("zz");

    test("one behind as many emptied ones is reached", async () => {
      const { parts, kept } = await withSpaces([...many(MAX_KEPT_SPACES), last], [last]);
      expect(await parts()).toEqual([[], [last]]);
      expect(await kept(ME)).toMatchObject({ kept: [{ key: last }], more: false });
    });

    test("each is in one part, whatever order the data server names them in, and no part looks at more than the most", async () => {
      const keys = [...many(250), "Odd 1", "Odd 2"];
      const { parts, spaces } = await withSpaces(keys.toReversed());
      const looked: string[] = [];
      const { readKeys } = spaces;
      Object.assign(spaces, {
        readKeys: (...asked: Parameters<typeof readKeys>) => (looked.push(asked[1]), readKeys(...asked)),
      });
      const found = await parts(() => Promise.resolve(expect(looked.splice(0)).toHaveLength(MAX_KEPT_SPACES)));
      expect(found.flat()).toEqual(keys);
    });

    test("a deletion that begins or ends between two parts hides none", async () => {
      const [begins, ends] = [key("p150"), key("p160")];
      const { parts, deletions } = await withSpaces(many(250));
      const begun = await deletions.begin(asUser(ME), ends);
      const found = await parts(async (part) => {
        if (part === 1) await deletions.begin(asUser(ME), begins);
        if (part === 1) await deletions.end(ME, ends, begun);
      });
      expect(found[0]?.[0]).toBe(ends);
      expect(new Set(found.flat())).toEqual(new Set(many(250)));
      expect(found[1]).toContain(begins);
    });

    test("one made between two parts hides none, and is in the list asked for anew at the latest", async () => {
      const [before, after] = [key("a-new"), key("zz-new")];
      const { parts, put } = await withSpaces(many(150), [...many(150), before, after]);
      const found = (await parts(() => Promise.all([put(before), put(after)]))).flat();
      expect(found).toEqual([...many(150), after]);
      expect((await parts()).flat()).toEqual([before, ...many(150), after]);
    });

    test("more unfinished deletions than one part holds are all listed, and the list ends", async () => {
      const { parts, deletions } = await withSpaces([...many(230), last], [last]);
      for (const at of many(230)) await deletions.begin(asUser(ME), at);
      expect(new Set((await parts()).flat())).toEqual(new Set([...many(230), last]));
    });

    test("a key the member has no space under is only a place in the order", async () => {
      const { listed } = await withSpaces(many(3));
      expect((await listed(ME, `${key("p000")}x`)).listed.map((each) => each.key)).toEqual(many(3).slice(1));
      expect(await listed(ME, "~")).toEqual({ listed: [], next: undefined });
    });
  });

  test("is listed, ended and deleted also when it is more than can be read, and its export is refused", async () => {
    const { store, spaces, kept, listed, stateOf, endWrites, delete: remove } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    Object.assign(spaces, { read: () => Promise.reject(new Error("too much")) });
    await expect(kept(ME)).rejects.toThrow("too much");
    expect(await listed(ME)).toEqual({ listed: [{ key: NOTES_KEY, plugin: NOTES, deleting: false }], next: undefined });
    expect(await stateOf(ME, NOTES)).toBe("kept");
    await endWrites(ME, NOTES);
    expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
    expect(await listed(ME)).toEqual({ listed: [], next: undefined });
  });

  test("throws, and never answers less, while the data server is away", async () => {
    const { store, kept, listed, state } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    state.away = true;
    for (const asked of [kept(ME), listed(ME), store.read(ME, NOTES, "k")])
      expect(await asked.catch(() => "threw")).toBe("threw");
  });
});

describe("a deletion", () => {
  test("that stopped is shown, keeps the plugin from storing, and is finished by asking again", async () => {
    const setUp = setup();
    await setUp.store.write(ME, NOTES, "k", { n: 1 }, always);
    setUp.before(() => {
      setUp.state.away = true;
      return Promise.resolve();
    });
    expect(await setUp.delete(asUser(ME), NOTES_KEY).catch(() => "threw")).toBe("threw");
    setUp.state.away = false;
    expect((await setUp.kept(ME)).kept).toMatchObject([{ key: NOTES_KEY, deleting: true }]);
    expect(await setUp.stateOf(ME, NOTES)).toBe("deleting");
    expect(await setUp.store.read(ME, NOTES, "k").catch(() => "threw")).toBe("threw");
    expect(await setUp.store.write(ME, NOTES, "k2", { n: 2 }, always).catch(() => "threw")).toBe("threw");
    expect(await setUp.delete(asUser(ME), NOTES_KEY)).toBe("deleted");
    expect(setUp.marked.size).toBe(0);
    expect((await setUp.kept(ME)).kept).toEqual([]);
    expect(await setUp.store.write(ME, NOTES, "k2", { n: 2 }, always)).toBe("ok");
  });

  test("is what an erasure left unfinished, too: exported, no plugin's, and finished by the member", async () => {
    const { store, held, kept, stateOf, endWrites, delete: remove } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    const space = held.get(`${ME}/${NOTES_KEY}`);
    if (space === undefined) throw new Error("no space");
    space.fence = null;
    expect((await kept(ME)).kept).toMatchObject([{ key: NOTES_KEY, deleting: true, values: { "k.k": { n: 1 } } }]);
    expect(await stateOf(ME, NOTES)).toBe("deleting");
    expect(await store.read(ME, NOTES, "k").catch(() => "threw")).toBe("threw");
    expect(await store.write(ME, NOTES, "k2", { n: 2 }, always).catch(() => "threw")).toBe("threw");
    await endWrites(ME, NOTES);
    expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
    expect(await stateOf(ME, NOTES)).toBe("none");
    expect(await store.write(ME, NOTES, "k2", { n: 2 }, always)).toBe("ok");
    expect(await store.read(ME, NOTES, "k")).toBeUndefined();
  });

  describe("on record whose values and fence went another way", () => {
    /** Stopped after it was on record, and emptied since: by an erasure that stopped later, or by another app. */
    const emptied = async (how: "no fence" | "no space") => {
      const setUp = setup();
      await setUp.store.write(ME, NOTES, "k", { n: 1 }, always);
      const under = await setUp.spaces.open(ME, NOTES_KEY);
      const answers = [true, false];
      const stopped = setUp.delete(asUser(ME), NOTES_KEY, () => Promise.resolve(answers.shift() === true));
      expect(await stopped.catch(() => "threw")).toBe("threw");
      if (how === "no space") setUp.held.clear();
      else setUp.held.set(`${ME}/${NOTES_KEY}`, { fence: null, values: new Map() });
      return { ...setUp, under };
    };

    test.each(["no fence", "no space"] as const)(
      "is listed with %s left, and finished by asking again",
      async (how) => {
        const { held, kept, stateOf, marked, store, spaces, under, delete: remove } = await emptied(how);
        expect(await stateOf(ME, NOTES)).toBe("deleting");
        expect(await kept(ME)).toEqual({
          kept: [{ key: NOTES_KEY, plugin: NOTES, deleting: true, values: {} }],
          more: false,
        });
        expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
        expect(marked.size).toBe(0);
        expect((await kept(ME)).kept).toEqual([]);
        expect(await stateOf(ME, NOTES)).toBe("none");
        const late = [{ op: "put", rkey: "k.late", value: { n: 1 }, held: false }] as const;
        expect(await spaces.change(ME, NOTES_KEY, under.fence, late)).toBe("superseded");
        expect(held.get(`${ME}/${NOTES_KEY}`)?.values.size).toBe(0);
        expect(await store.write(ME, NOTES, "k2", { n: 2 }, always)).toBe("ok");
      },
    );

    test("stays on record while the data server is away, or refuses the fence", async () => {
      const { state, marked, spaces, delete: remove } = await emptied("no space");
      state.away = true;
      expect(await remove(asUser(ME), NOTES_KEY).catch(() => "threw")).toBe("threw");
      state.away = false;
      Object.assign(spaces, { open: () => Promise.reject(new Error("refused")) });
      expect(await remove(asUser(ME), NOTES_KEY).catch(() => "threw")).toBe("threw");
      expect(marked.size).toBe(1);
    });

    test("takes a value written after the fence was made anew, too", async () => {
      const { held, marked, before, delete: remove } = await emptied("no space");
      before(() => {
        held.get(`${ME}/${NOTES_KEY}`)?.values.set("k.late", { n: 1 });
        return Promise.resolve();
      });
      expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
      expect(held.get(`${ME}/${NOTES_KEY}`)?.values.size).toBe(0);
      expect(marked.size).toBe(0);
    });

    test("is listed before the spaces of a data server that has more than are read", async () => {
      const { spaces, kept } = await emptied("no space");
      for (let n = 0; n < MAX_EXPORTED_SPACES; n += 1) {
        const key = `feed-${n}:did:web:example.com`;
        const { fence } = await spaces.open(ME, key);
        await spaces.change(ME, key, fence, [{ op: "put", rkey: "k.k", value: { n }, held: false }]);
      }
      const found = await kept(ME);
      expect(found.kept[0]).toMatchObject({ key: NOTES_KEY, deleting: true });
      expect(found.more).toBe(true);
    });
  });

  describe("overtaken by a later one that finished, after which the plugin stored something new", () => {
    /** The later deletion, whole, and then a first new value. */
    const overtaking =
      ({ store, delete: remove }: ReturnType<typeof setup>) =>
      async () => {
        expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
        expect(await store.write(ME, NOTES, "new", { n: 2 }, always)).toBe("ok");
      };
    const expectNewKept = async ({ kept, stateOf }: ReturnType<typeof setup>) => {
      expect((await kept(ME)).kept).toMatchObject([{ key: NOTES_KEY, deleting: false, values: { "k.new": { n: 2 } } }]);
      expect(await stateOf(ME, NOTES)).toBe("kept");
    };

    test("while its own beginning was not answered yet, leaves that", async () => {
      const setUp = setup();
      await setUp.store.write(ME, NOTES, "k", { n: 1 }, always);
      const { begin } = setUp.deletions;
      Object.assign(setUp.deletions, {
        begin: async (...args: Parameters<typeof begin>) => {
          Object.assign(setUp.deletions, { begin });
          const begun = await begin(...args);
          await overtaking(setUp)();
          return begun;
        },
      });
      expect(await setUp.delete(asUser(ME), NOTES_KEY)).toBe("deleted");
      await expectNewKept(setUp);
    });

    test("before its first change, leaves that", async () => {
      const setUp = setup();
      await setUp.store.write(ME, NOTES, "k", { n: 1 }, always);
      setUp.before(overtaking(setUp));
      expect(await setUp.delete(asUser(ME), NOTES_KEY)).toBe("deleted");
      await expectNewKept(setUp);
    });

    test.each(["refence", "open"] as const)("before it made the fence anew (%s), leaves that", async (making) => {
      const setUp = setup();
      await setUp.store.write(ME, NOTES, "k", { n: 1 }, always);
      const space = setUp.held.get(`${ME}/${NOTES_KEY}`);
      if (space === undefined) throw new Error("no space");
      space.fence = null;
      if (making === "open") {
        space.values.clear();
        await setUp.deletions.begin(asUser(ME), NOTES_KEY);
      }
      const made = setUp.spaces[making];
      Object.assign(setUp.spaces, {
        [making]: async (member: Did, key: string) => {
          Object.assign(setUp.spaces, { [making]: made });
          await overtaking(setUp)();
          return made(member, key);
        },
      });
      expect(await setUp.delete(asUser(ME), NOTES_KEY)).toBe("deleted");
      await expectNewKept(setUp);
    });
  });

  test("goes on when a removal of the plugin passed the fence meanwhile", async () => {
    const { store, before, endWrites, held, marked, delete: remove } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    before(() => endWrites(ME, NOTES));
    expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
    expect([held.get(`${ME}/${NOTES_KEY}`)?.values.size, marked.size]).toEqual([0, 0]);
  });

  test("changes nothing more once the account's own deletion took it off the record", async () => {
    const { store, before, held, deletions, marked, delete: remove } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    before(async () => {
      marked.clear();
      Object.assign(deletions, { stands: () => Promise.reject(new Error("the account is gone")) });
      const space = held.get(`${ME}/${NOTES_KEY}`);
      if (typeof space?.fence === "number") space.fence += 1;
    });
    expect(await remove(asUser(ME), NOTES_KEY).catch((error: Error) => error.message)).toBe("the account is gone");
    expect(held.get(`${ME}/${NOTES_KEY}`)?.values.size).toBe(1);
  });

  test("does not end one that began after it", async () => {
    const { store, marked, before, stateOf, delete: remove } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    before(async () => {
      const answers = [true, false];
      const newer = remove(asUser(ME), NOTES_KEY, () => Promise.resolve(answers.shift() === true));
      expect(await newer.catch(() => "threw")).toBe("threw");
    });
    expect(await remove(asUser(ME), NOTES_KEY).catch((error: Error) => error.message)).toContain("a later deletion");
    expect(marked.size).toBe(1);
    expect(await stateOf(ME, NOTES)).toBe("deleting");
    expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
    expect(await stateOf(ME, NOTES)).toBe("none");
  });

  test("ends the fence of a space with nothing in it yet, so a first value under way does not arrive after it", async () => {
    const { spaces, delete: remove } = setup();
    const { fence } = await spaces.open(ME, NOTES_KEY);
    expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
    const late = await spaces.change(ME, NOTES_KEY, fence, [{ op: "put", rkey: "k.k", value: { n: 1 }, held: false }]);
    expect(late).toBe("superseded");
  });

  test("sends nothing more once it may not go on, and stays on record", async () => {
    const { store, stateOf, held, delete: remove } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    const failed = (goOn: () => Promise<boolean>) =>
      remove(asUser(ME), NOTES_KEY, goOn).catch((error: Error) => error.message);
    expect(await failed(() => Promise.resolve(false))).toContain("no longer to be deleted");
    expect(await stateOf(ME, NOTES)).toBe("kept");
    const answers = [true, false];
    expect(await failed(() => Promise.resolve(answers.shift() === true))).toContain("not deleted in time");
    expect(await stateOf(ME, NOTES)).toBe("deleting");
    expect(held.get(`${ME}/${NOTES_KEY}`)?.values.size).toBe(1);
  });

  test("ends after a minute on a data server that takes ten seconds and keeps refusing", async () => {
    const { spaces, store, delete: remove } = setup();
    await store.write(ME, NOTES, "k", { n: 1 }, always);
    let [seconds, sent] = [0, 0];
    const clock = spyOn(performance, "now").mockImplementation(() => seconds * 1000);
    Object.assign(spaces, {
      change: () => {
        seconds += 10;
        sent += 1;
        return Promise.resolve("superseded");
      },
    });
    try {
      expect(await remove(asUser(ME), NOTES_KEY).catch((error: Error) => error.message)).toContain(
        "not deleted in time",
      );
    } finally {
      clock.mockRestore();
    }
    expect(sent).toBe(6);
  });

  test("takes every value, however many, and only that plugin's", async () => {
    const { spaces, store, kept, delete: remove } = setup();
    const { fence } = await spaces.open(ME, NOTES_KEY);
    const many = Array.from(
      { length: 450 },
      (_, n) => ({ op: "put", rkey: `k.${n}`, value: { n }, held: false }) as const,
    );
    await spaces.change(ME, NOTES_KEY, fence, many);
    await store.write(ME, { ...NOTES, name: "feed" }, "k", { n: 1 }, always);
    expect(await remove(asUser(ME), NOTES_KEY)).toBe("deleted");
    expect((await kept(ME)).kept.map(({ key }) => key)).toEqual(["feed:did:web:example.com"]);
    expect(await remove(asUser(ME), "never:did:web:example.com")).toBe("not_found");
  });
});

test.each([
  [NOTES, NOTES_KEY],
  [{ name: "notes", author: "did:web:localhost%3A3000" }, null],
  [{ name: "notes", author: `did:web:${"a".repeat(600)}` }, null],
  [{ name: "Notes", author: "did:web:example.com" }, null],
])("the space key of %p is %p", (plugin, key) => {
  expect(spaceKeyOf(plugin)).toBe(key);
  if (key !== null) expect(pluginOf(key)).toEqual(plugin);
});

test.each(["notes", ":did:web:example.com", "notes:", "Notes:did:web:example.com", "notes:example.com"])(
  "%p names no plugin",
  (key) => {
    expect(pluginOf(key)).toBeNull();
  },
);
