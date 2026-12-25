// Which notices a member sees by what they chose, over the real store and the real choices as `backend`, with only their
// own server faked: a sender is hidden the moment they say so, and a server that is away never shows what they hid.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createNotificationChoices, READ_MINUTES } from "../libs/postgres/notification-choices.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Change, Member, Source } from "../modules/preferences/notification-settings/contracts.ts";
import { communitySource, createNotificationSettings } from "../modules/preferences/notification-settings/settings.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { changeTime, inChangeTime } from "../shared/change-time.ts";
import type { Did } from "../shared/identity/index.ts";
import type { StoreFailure } from "../shared/store-failure.ts";
import { memberNotices } from "./member-notices.ts";

const [ME, ASKER, OTHER, GROUP] = ["a", "b", "c", "g"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
  Did,
  Did,
  Did,
  Did,
];

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let me: Member & { readonly sessionId: string; readonly sessionCreatedAt: Date };
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => {
  await postgres.empty(database);
  const [userId = ""] = await signUp(admin, ME, ASKER, OTHER);
  me = { did: ME, userId, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) };
});
const admin = (text: string) => postgres.sql(database, text);

/** Runs once, before the next save has its turn. */
const turns = { before: async () => {} };

/** The member's server: one record, which may be refused, away, or changed by another app as unset writes. */
function server(record: unknown = null) {
  const at = {
    record,
    cid: 0,
    reads: 0,
    fails: null as StoreFailure | null,
    /** Runs once, after unset read and before it writes. */
    beforeWriting: async () => {},
    /** Runs once, after unset wrote and before it has the answer. */
    afterWriting: async () => {},
    /** Runs once, after the record was looked up and before unset has it. */
    afterReading: async () => {},
    change(next: unknown) {
      at.record = next;
      at.cid += 1;
    },
  };
  const once = async (key: "beforeWriting" | "afterWriting" | "afterReading") => {
    const run = at[key];
    at[key] = async () => {};
    await run();
  };
  const watched: Did[] = [];
  /** When each watch has to be over. */
  const watchedUntil: (number | undefined)[] = [];
  const settings = createNotificationSettings({
    store: {
      async load() {
        at.reads += 1;
        if (at.fails !== null) return { ok: false, failure: at.fails };
        const read = { ok: true as const, value: at.record, cid: String(at.cid) };
        await once("afterReading");
        return read;
      },
      async saveOver(_did, next, cid) {
        await once("beforeWriting");
        if (at.fails !== null) return { ok: false, failure: at.fails };
        if (cid !== String(at.cid)) return { ok: false, failure: "conflict" };
        at.change(next);
        await once("afterWriting");
        return { ok: true };
      },
    },
    choices: createNotificationChoices(pool),
    serialize: async (_did, work) => {
      const { before } = turns;
      turns.before = async () => {};
      await before();
      return await work();
    },
    watch: async (did) => {
      watched.push(did);
      watchedUntil.push(changeTime()?.deadlineAt);
    },
    now: () => "2026-12-22T00:00:00.000Z",
  });
  const store = createNotificationStore(pool);
  const tell = memberNotices({ memberUser: async () => me.userId, settings, store });
  const inbox = createNotifications(
    store,
    async () => me,
    async () => ({ status: "invalid" }),
    settings.known,
  );
  const list = async () => {
    const read = await inbox.list(new Headers(), 50);
    if (!read.ok) throw new Error("no session");
    const { entries, count, waiting } = read.list;
    return { from: entries.map((entry) => entry.about ?? entry.community ?? entry.reason), count, waiting };
  };
  return {
    at,
    watched,
    watchedUntil,
    settings,
    store,
    list,
    follow: (about: Did) => tell(ME, { reason: "new_follower", about }),
    asked: (community: Did) => tell(ME, { reason: "community_join_request", community }),
    save: (...changes: Change[]) => settings.edit(me, changes),
  };
}
const hiding = (...sources: Source[]) => ({
  notifications: { sources: sources.map((source) => ({ source, show: false })) },
});
/** Makes what is held `minutes` older. */
const later = (minutes: number) =>
  admin(`UPDATE app.notification_choices SET read_at = read_at - interval '${minutes} minutes',
           failed_at = failed_at - interval '${minutes} minutes'`);

test("a read that several notices wait for ends for nobody with the change that asked first, which waits no longer", async () => {
  const { at, follow, list, watched } = server(hiding("communities"));
  const over: (boolean | undefined)[] = [];
  at.afterReading = async () => {
    await Bun.sleep(300);
    over.push(changeTime()?.deadline.aborted);
    if (over[0] !== false) at.fails = "pds_unreachable";
  };
  const start = performance.now();
  const first = inChangeTime(() => follow(ASKER), 50).then(() => performance.now() - start);
  const second = follow(OTHER);
  expect(await first).toBeLessThan(250);
  await second;
  expect(over).toEqual([false]);
  expect(at.reads).toBe(1);
  expect(watched).toEqual([ME]);
  expect((await list()).from.toSorted()).toEqual([ASKER, OTHER]);
});

test("a save's request to hear of changes elsewhere has a time of its own", async () => {
  const { save, watchedUntil } = server();
  await inChangeTime(() => save({ source: "people", show: false }), 1_000);
  expect(watchedUntil).toHaveLength(1);
  expect(watchedUntil[0]).toBeGreaterThan(performance.now() + 5_000);
});

describe("hiding a sender", () => {
  test("hides at once what is listed and what comes, and showing it again brings back what was there", async () => {
    const { follow, list, save } = server();
    await follow(ASKER);
    expect(await list()).toEqual({ from: [ASKER], count: 1, waiting: false });
    await save({ source: "people", show: false });
    await follow(OTHER);
    expect(await list()).toEqual({ from: [], count: 0, waiting: false });
    await save({ source: "people", show: true });
    expect(await list()).toEqual({ from: [ASKER], count: 1, waiting: false });
  });

  test("holds while their server is away, says it is not saved, and is saved once the server answers", async () => {
    const { at, follow, list, save, settings } = server();
    await follow(ASKER);
    at.fails = "pds_unreachable";
    expect(await save({ source: "people", show: false })).toMatchObject({ ok: true, saving: ["people"], old: true });
    await follow(OTHER);
    expect(await list()).toEqual({ from: [], count: 0, waiting: false });
    expect(await settings.get(me)).toMatchObject({ ok: true, saving: ["people"], old: true });
    at.fails = null;
    await later(2);
    expect(await list()).toEqual({ from: [], count: 0, waiting: false });
    expect(at.record).toMatchObject({ notifications: { sources: [{ source: "people", show: false }] } });
    expect(await settings.get(me)).toMatchObject({ ok: true, saving: [] });
  });

  test.each(["scope_missing", "session_ended", "failed"] as const)(
    "that their server refuses (%s) is taken back, and what was hidden before stays",
    async (failure) => {
      const { at, asked, follow, list, save } = server();
      await follow(ASKER);
      await asked(GROUP);
      at.fails = "pds_unreachable";
      await save({ source: "communities", show: false });
      at.fails = failure;
      expect(await save({ source: "people", show: false })).toEqual({ ok: false, reason: failure });
      expect(await list()).toMatchObject({ from: [ASKER] });
    },
  );

  test("again and again while their server is away is held once, and showing it ends them all", async () => {
    const { at, save, settings } = server();
    await settings.get(me);
    at.fails = "pds_unreachable";
    for (let n = 0; n < 3; n += 1)
      await save({ source: "people", show: false }, { source: "communities", show: false });
    await save({ source: "people", show: false });
    expect(await admin("SELECT cardinality(muted) FROM app.notification_choices")).toBe("2");
    expect(await settings.get(me)).toMatchObject({ saving: ["communities", "people"] });
    at.fails = null;
    expect(await save({ source: "people", show: true })).toMatchObject({ ok: true, saving: [] });
    expect(at.record).toMatchObject({
      notifications: {
        sources: [
          { source: "communities", show: false },
          { source: "people", show: true },
        ],
      },
    });
  });

  test("holds before their server has answered", async () => {
    const { at, follow, list, save } = server();
    await follow(ASKER);
    let during: unknown;
    at.beforeWriting = async () => {
      during = (await list()).from;
    };
    await save({ source: "people", show: false });
    expect(during).toEqual([]);
  });

  test("holds when another save of that sender lands first and the server then goes away", async () => {
    const { at, follow, list, save } = server();
    await follow(ASKER);
    const [reading, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let hide: Promise<unknown> | undefined;
    at.beforeWriting = async () => {
      at.afterReading = async () => {
        reading.resolve();
        await go.promise;
      };
      hide = save({ source: "people", show: false });
      await reading.promise;
    };
    // This one read before the sender was hidden, so what it writes says nothing of it, and it stays hidden here.
    expect(await save({ source: "people", badge: false })).toMatchObject({ ok: true, saving: ["people"] });
    at.fails = "pds_unreachable";
    go.resolve();
    expect(await hide).toMatchObject({ ok: true, saving: ["people"] });
    expect(await list()).toMatchObject({ from: [] });
  });

  describe("twice at once, one refused for a reset in it and one while the server is away", () => {
    const refused = [
      { source: "people", show: false },
      { source: "communities", reset: true, was: { show: true, badge: true } },
    ] as const;
    const listed = async (store: ReturnType<typeof server>["store"]) => (await store.list(me, 50)).entries.length;
    /** Starts a save and holds it after it hid the sender and read the record. */
    const held = async ({ at, save }: ReturnType<typeof server>, ...changes: Change[]) => {
      const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      at.afterReading = async () => {
        reached.resolve();
        await go.promise;
      };
      const saving = save(...changes);
      await reached.promise;
      return async () => {
        go.resolve();
        return await saving;
      };
    };

    test.each(["refused", "waiting"] as const)("holds when the %s one hid the sender first", async (first) => {
      const site = server(hiding("communities"));
      await site.follow(ASKER);
      const hide = { source: "people", show: false } as const;
      const [one, two] =
        first === "refused"
          ? [await held(site, ...refused), await held(site, hide)]
          : [await held(site, hide), await held(site, ...refused)];
      const [refuse, wait] = first === "refused" ? [one, two] : [two, one];
      expect(await refuse()).toEqual({ ok: false, reason: "conflict" });
      expect(await listed(site.store)).toBe(0);
      site.at.fails = "pds_unreachable";
      expect(await wait()).toMatchObject({ ok: true, saving: ["people"] });
      expect(await listed(site.store)).toBe(0);
    });

    test("holds when the refusal comes last, and is saved once the server answers", async () => {
      const site = server(hiding("communities"));
      await site.follow(ASKER);
      const refuse = await held(site, ...refused);
      site.at.fails = "pds_unreachable";
      expect(await site.save({ source: "people", show: false })).toMatchObject({ ok: true, saving: ["people"] });
      site.at.fails = null;
      expect(await refuse()).toEqual({ ok: false, reason: "conflict" });
      expect(await listed(site.store)).toBe(0);
      await later(2);
      expect(await site.list()).toMatchObject({ from: [] });
      expect(site.at.record).toMatchObject({
        notifications: { sources: [{ source: "communities" }, { source: "people", show: false }] },
      });
    });

    test("is taken back once both are refused", async () => {
      const site = server(hiding("communities"));
      await site.follow(ASKER);
      const [one, two] = [await held(site, ...refused), await held(site, ...refused)];
      await one();
      expect(await listed(site.store)).toBe(0);
      await two();
      expect(await listed(site.store)).toBe(1);
    });
  });

  test("leaves entries it hides out of reach of a dismissal and of the seen mark", async () => {
    const { follow, list, save, store } = server();
    await follow(ASKER);
    const [hidden] = (await store.list(me, 1)).entries;
    await save({ source: "people", show: false });
    await store.insert(me.userId, { reason: "sign_in" }, undefined);
    const [shown] = (await store.list(me, 1)).entries;
    if (hidden === undefined || shown === undefined) throw new Error("not stored");
    await store.markSeen(me, hidden.id);
    expect(await list()).toMatchObject({ count: 1 });
    await store.dismiss(me, [hidden.id]);
    await store.dismissUpTo(me, hidden.id);
    expect(await list()).toMatchObject({ count: 1 });
    await store.dismissUpTo(me, shown.id);
    expect(await list()).toMatchObject({ count: 0 });
    await save({ source: "people", show: true });
    expect(await list()).toMatchObject({ from: [ASKER] });
  });
});

describe("a list that is full", () => {
  const others = Array.from({ length: 500 }, (_, n) => ({ source: `plugin:p${n}`, show: false }));
  const pending = async () => {
    const site = server({ notifications: { sources: others } });
    await site.settings.get(me);
    await site.follow(ASKER);
    site.at.fails = "pds_unreachable";
    expect(await site.save({ source: "people", show: false })).toMatchObject({ ok: true, saving: ["people"] });
    site.at.fails = null;
    expect(await site.list()).toMatchObject({ from: [] });
    return site;
  };

  test.each([
    ["shown", { source: "people", show: true }],
    ["reset", { source: "people", reset: true }],
    ["reset from what the page showed", { source: "people", reset: true, was: { show: false, badge: true } }],
  ] as const)("lets one more, hidden while the server was away, be %s", async (_name, change) => {
    const site = await pending();
    expect(await site.save(change)).toMatchObject({ ok: true, saving: [] });
    expect(await site.list()).toMatchObject({ from: [ASKER] });
    expect((site.at.record as { notifications: { sources: unknown[] } }).notifications.sources).toHaveLength(500);
  });

  test("keeps one more hidden and waiting, and everything else can be read and changed", async () => {
    const { at, list, save, settings } = await pending();
    expect(await settings.get(me)).toMatchObject({ ok: true, saving: ["people"] });
    expect(await save({ source: "plugin:p1", badge: false })).toMatchObject({ ok: true, saving: ["people"] });
    expect(at.record).toMatchObject({ notifications: { sources: { 1: { source: "plugin:p1", badge: false } } } });
    await later(2);
    const { reads } = at;
    await list();
    await list();
    expect(at.reads).toBe(reads + 1);
    // Room for it: it is saved with what made the room.
    expect(await save({ source: "plugin:p1", reset: true })).toMatchObject({ ok: true, saving: [] });
    expect((at.record as { notifications: { sources: unknown[] } }).notifications.sources).toContainEqual(
      expect.objectContaining({ source: "people" }),
    );
    expect(await list()).toMatchObject({ from: [] });
  });

  describe("with all communities hidden", () => {
    const full = [{ source: "communities", show: false }, ...others.slice(1)];
    const own = communitySource(GROUP);

    test("refuses hiding one by name, which showing them all would otherwise undo", async () => {
      const { at, asked, list, save } = server({ notifications: { sources: full } });
      await asked(GROUP);
      expect(await save({ source: own, show: false })).toEqual({ ok: false, reason: "full" });
      expect(at.record).toEqual({ notifications: { sources: full } });
      // Refused, so nothing of it is left: the member was told.
      expect(await save({ source: "communities", show: true })).toMatchObject({ ok: true, saving: [] });
      await asked(GROUP);
      expect(await list()).toMatchObject({ from: [GROUP] });
    });

    test("keeps one hidden by name while the server was away, also once all are shown", async () => {
      const { at, asked, list, save, settings } = server({ notifications: { sources: full } });
      await settings.get(me);
      at.fails = "pds_unreachable";
      expect(await save({ source: own, show: false })).toMatchObject({ ok: true, saving: [own] });
      at.fails = null;
      expect(await save({ source: "communities", show: true })).toMatchObject({ ok: true, saving: [own] });
      await asked(GROUP);
      expect(await list()).toMatchObject({ from: [] });
      expect(await save({ source: own, show: true })).toMatchObject({ ok: true, saving: [] });
      await asked(GROUP);
      expect(await list()).toMatchObject({ from: [GROUP] });
    });
  });

  test("with room, keeps a community hidden by name though all are, and it stays so once all are shown", async () => {
    const { at, asked, list, save } = server(hiding("communities"));
    const own = communitySource(GROUP);
    expect(await save({ source: own, show: false })).toMatchObject({ ok: true, saving: [] });
    expect(at.record).toMatchObject({
      notifications: { sources: [{ source: "communities" }, { source: own, show: false }] },
    });
    expect(await save({ source: "communities", show: true })).toMatchObject({ ok: true });
    await asked(GROUP);
    expect(await list()).toMatchObject({ from: [] });
  });

  test("refuses one more while the server answers", async () => {
    const { save } = server({ notifications: { sources: others } });
    expect(await save({ source: "people", show: false })).toEqual({ ok: false, reason: "full" });
    expect(await save({ source: "plugin:p1", show: true })).toMatchObject({ ok: true });
  });
});

describe("a hide that a later save ended", () => {
  test("is not written once its turn comes, and what came with it is", async () => {
    const { at, list, follow, save } = server();
    await follow(ASKER);
    const [reading, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    // The hide is noted, and its turn comes only after the other save: the test's `serialize` lets it wait here.
    turns.before = async () => {
      reading.resolve();
      await go.promise;
    };
    const hide = save({ source: "people", show: false, badge: false }, { source: "communities", badge: false });
    await reading.promise;
    expect(await list()).toMatchObject({ from: [] });
    expect(await save({ source: "people", show: true })).toMatchObject({ ok: true, saving: [] });
    go.resolve();
    expect(await hide).toMatchObject({ ok: true, saving: [] });
    expect(await list()).toMatchObject({ from: [ASKER] });
    expect(at.record).toMatchObject({
      notifications: {
        sources: [
          { source: "people", show: true, badge: false },
          { source: "communities", show: true, badge: false },
        ],
      },
    });
  });

  test("but one that came after the save that shows it stays, and that save is told", async () => {
    const { list, follow, save } = server();
    await follow(ASKER);
    const [arrived, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    turns.before = async () => {
      arrived.resolve();
      await go.promise;
    };
    const show = save({ source: "people", show: true });
    await arrived.promise;
    expect(await save({ source: "people", show: false })).toMatchObject({ ok: true });
    go.resolve();
    expect(await show).toEqual({ ok: false, reason: "conflict" });
    expect(await list()).toMatchObject({ from: [] });
  });
});

describe("settings that cannot be read", () => {
  test("keep hidden what was last read as hidden, however long ago", async () => {
    const { at, follow, list, store } = server(hiding("people"));
    await list();
    at.fails = "pds_unreachable";
    await later(60 * 24);
    await follow(ASKER);
    expect(await list()).toEqual({ from: [], count: 0, waiting: false });
    expect(await store.hasWaiting(me)).toBe(false);
  });

  test("and were never read hold the notice back, all but security, and say so", async () => {
    const { at, asked, follow, list, store } = server(hiding("people"));
    at.fails = "pds_unreachable";
    await follow(ASKER);
    await asked(GROUP);
    await store.insert(me.userId, { reason: "account_deletion_requested" }, undefined);
    expect(await list()).toEqual({ from: ["account_deletion_requested"], count: 1, waiting: true });
    at.fails = null;
    await later(2);
    expect(await list()).toEqual({ from: ["account_deletion_requested", GROUP], count: 2, waiting: false });
  });

  test("leave what waits uncounted as seen by a visit that could not list it", async () => {
    const { at, follow, list, store } = server();
    at.fails = "pds_unreachable";
    await follow(ASKER);
    await store.insert(me.userId, { reason: "account_deletion_requested" }, undefined);
    const [newest] = (await store.list(me, 1)).entries;
    if (newest === undefined) throw new Error("not stored");
    await store.markSeen(me, newest.id);
    at.fails = null;
    await later(2);
    expect(await list()).toMatchObject({ from: ["account_deletion_requested", ASKER], count: 2 });
    await store.markSeen(me, newest.id);
    expect(await list()).toMatchObject({ count: 0 });
  });

  describe("after they may have changed", () => {
    test("list nothing by the old ones, and all of it once they are read", async () => {
      const { at, asked, follow, list, settings, store } = server();
      await follow(ASKER);
      await store.insert(me.userId, { reason: "account_deletion_requested" }, undefined);
      expect(await list()).toMatchObject({ from: ["account_deletion_requested", ASKER], waiting: false });
      at.change(hiding("people"));
      at.fails = "pds_unreachable";
      await settings.changedElsewhere(me.userId);
      await follow(OTHER);
      await asked(GROUP);
      expect(await list()).toEqual({ from: ["account_deletion_requested"], count: 1, waiting: true });
      await later(60 * 24);
      expect(await list()).toEqual({ from: ["account_deletion_requested"], count: 1, waiting: true });
      at.fails = null;
      await later(2);
      expect(await list()).toEqual({ from: [GROUP, "account_deletion_requested"], count: 2, waiting: false });
    });

    test("keep a notice from a sender the old ones hid, who may be shown by now", async () => {
      const { at, follow, list, settings } = server(hiding("people"));
      await list();
      at.change(null);
      at.fails = "pds_unreachable";
      await settings.changedElsewhere(me.userId);
      await follow(ASKER);
      expect(await list()).toEqual({ from: [], count: 0, waiting: true });
      at.fails = null;
      await later(2);
      expect(await list()).toEqual({ from: [ASKER], count: 1, waiting: false });
    });

    test("still keep out a sender hidden here meanwhile", async () => {
      const { at, asked, follow, list, save, settings } = server();
      await list();
      at.fails = "pds_unreachable";
      await settings.changedElsewhere(me.userId);
      await save({ source: "people", show: false });
      await follow(ASKER);
      expect(await list()).toEqual({ from: [], count: 0, waiting: false });
      await asked(GROUP);
      expect(await list()).toEqual({ from: [], count: 0, waiting: true });
    });
  });

  describe("after they changed elsewhere while a save here was being noted", () => {
    /** A server where another app writes `record` right after the save, and which is then away. */
    const overtaken = async (record: unknown, meanwhile = async () => {}) => {
      const made = server();
      await made.follow(ASKER);
      await made.list();
      made.at.afterWriting = async () => {
        made.at.change(record);
        await meanwhile();
        await made.settings.changedElsewhere(me.userId);
        made.at.fails = "pds_unreachable";
      };
      const back = async () => {
        made.at.fails = null;
        await later(2);
      };
      return { ...made, back };
    };

    test("list nothing by what the save wrote, and go by the other app's once read", async () => {
      const { back, list, save } = await overtaken(hiding("people"));
      expect(await save({ source: "communities", badge: false })).toMatchObject({ ok: true });
      expect(await list()).toEqual({ from: [], count: 0, waiting: true });
      await back();
      expect(await list()).toEqual({ from: [], count: 0, waiting: false });
    });

    test("keep hidden who was hidden here meanwhile, and save that once the server answers", async () => {
      const { at, back, list, save } = await overtaken(null, async () => {
        await createNotificationChoices(pool).mute(me.userId, ["people"], crypto.randomUUID());
      });
      await save({ source: "communities", badge: false });
      expect(await list()).toEqual({ from: [], count: 0, waiting: false });
      await back();
      expect(await list()).toEqual({ from: [], count: 0, waiting: false });
      expect(at.record).toMatchObject({ notifications: { sources: [{ source: "people", show: false }] } });
    });

    test("show again who the save hid, when the other app did", async () => {
      const { at, back, list, save } = await overtaken(null);
      await save({ source: "people", show: false });
      expect(await list()).toEqual({ from: [], count: 0, waiting: true });
      await back();
      expect(await list()).toEqual({ from: [ASKER], count: 1, waiting: false });
      expect(at.record).toBeNull();
    });
  });

  test("are not asked for again on each notice", async () => {
    const { at, follow } = server();
    at.fails = "pds_unreachable";
    await follow(ASKER);
    await follow(OTHER);
    expect(at.reads).toBe(1);
    await later(2);
    await follow(OTHER);
    expect(at.reads).toBe(2);
  });
});

describe("a choice", () => {
  test("is read once, then again after an hour or as soon as another app changed it", async () => {
    const { at, follow, list, settings } = server();
    await follow(ASKER);
    await list();
    expect(at.reads).toBe(1);
    at.change(hiding("people"));
    expect(await list()).toMatchObject({ from: [ASKER] });
    await settings.changedElsewhere(me.userId);
    expect(await list()).toMatchObject({ from: [] });
    at.change(null);
    await later(61);
    expect(await list()).toMatchObject({ from: [ASKER] });
  });

  test("that another app changes while unset reads the old one is read again", async () => {
    const { at, follow, list, settings } = server();
    await follow(ASKER);
    await later(61);
    at.afterReading = async () => {
      at.change(hiding("people"));
      await settings.changedElsewhere(me.userId);
    };
    await list();
    expect(await list()).toMatchObject({ from: [] });
  });

  test("for one community wins over all communities, on the list and on the bell", async () => {
    const { asked, list, save } = server();
    await asked(GROUP);
    const own = communitySource(GROUP);
    await save({ source: "communities", show: false });
    expect(await list()).toMatchObject({ from: [] });
    await save({ source: own, badge: false });
    expect(await list()).toMatchObject({ from: [] });
    await save({ source: own, show: true });
    expect(await list()).toMatchObject({ from: [GROUP], count: 0 });
    await save({ source: own, reset: true, was: { show: true, badge: false } });
    expect(await list()).toMatchObject({ from: [] });
  });

  test("is not reset by a page drawn before it was made", async () => {
    const { at, follow, list, save } = server({ notifications: { sources: [{ source: "people", badge: false }] } });
    await follow(ASKER);
    const drawn = { source: "people", reset: true, was: { show: true, badge: false } } as const;
    await save({ source: "people", show: false });
    expect(await save(drawn)).toEqual({ ok: false, reason: "conflict" });
    expect(await list()).toMatchObject({ from: [] });
    // Nor while the newer one is only held here, their server being away as it was made.
    at.change({ notifications: { sources: [{ source: "people", badge: false }] } });
    at.fails = "pds_unreachable";
    await save({ source: "people", show: false });
    at.fails = null;
    expect(await save(drawn)).toEqual({ ok: false, reason: "conflict" });
    expect(await list()).toMatchObject({ from: [] });
    expect(await save({ ...drawn, was: { show: false, badge: false } })).toMatchObject({ ok: true, saving: [] });
    // Reset already, so there is nothing newer to undo.
    expect(await save(drawn)).toMatchObject({ ok: true });
    expect(await list()).toMatchObject({ from: [ASKER] });
  });

  test("is read once for all the notices that come together, and again when it changed as it was read", async () => {
    const { at, follow, list, settings, watched } = server();
    await follow(ASKER);
    await later(61);
    [at.reads, watched.length] = [0, 0];
    await Promise.all(Array.from({ length: 20 }, () => follow(OTHER)));
    expect([at.reads, watched]).toEqual([1, [ME]]);
    await later(61);
    at.afterReading = async () => {
      at.change(hiding("people"));
      await settings.changedElsewhere(me.userId);
    };
    expect(await Promise.all([list(), list()])).toMatchObject([{ from: [] }, { from: [] }]);
    expect(at.reads).toBe(3);
  });

  test("another app changed meanwhile is a conflict only when it is the same one", async () => {
    const { at, save } = server({ notifications: { sources: [] } });
    at.beforeWriting = async () => at.change({ ...hiding("plugin:hello"), theirs: 1 });
    expect(await save({ source: "people", badge: false })).toMatchObject({ ok: true });
    expect(at.record).toMatchObject({
      theirs: 1,
      notifications: {
        sources: [
          { source: "plugin:hello", show: false },
          { source: "people", badge: false },
        ],
      },
    });
    at.beforeWriting = async () => at.change(hiding("people"));
    expect(await save({ source: "people", badge: true })).toEqual({ ok: false, reason: "conflict" });
    expect(at.record).toEqual(hiding("people"));
  });

  test("of security is refused, and nothing is written", async () => {
    const { at, save } = server();
    expect(await save({ source: "security", show: false })).toEqual({ ok: false, reason: "invalid_request" });
    expect(at.record).toBeNull();
  });
});

describe("choices that are not of their kind", () => {
  const many = (length: number) =>
    Array.from({ length }, (_, n) => ({ source: `plugin:p${n}`, show: true, badge: true }));
  const BROKEN = [
    { notifications: "x" },
    { notifications: { sources: { people: false } } },
    { notifications: { sources: [{ source: "people", show: "no" }] } },
    { notifications: { sources: ["people"] } },
    { notifications: { sources: [{ source: 7, show: false }] } },
    { notifications: { sources: [{ source: "x".repeat(65) }] } },
    { notifications: { sources: [{ source: "people", show: true }, { source: "é".repeat(33) }] } },
    { notifications: { sources: many(501) } },
    "a record",
  ];

  test.each(BROKEN)("leave who was hidden hidden, as a server that is away does: %#", async (broken) => {
    const { at, follow, list, settings } = server(hiding("people"));
    expect(await settings.get(me)).toMatchObject({ ok: true });
    at.change(broken);
    await later(READ_MINUTES + 1);
    await follow(ASKER);
    expect((await list()).from).toEqual([]);
    const read = await settings.get(me);
    expect(read).toMatchObject({ ok: true, old: true });
    expect(read.ok && read.settings.get("people")).toEqual({ show: false, badge: true });
    expect(at.record).toEqual(broken);
  });

  test("were never read before: notices wait, and hiding someone holds here and is not taken back", async () => {
    const { at, asked, list, save, settings } = server(BROKEN[0]);
    await asked(GROUP);
    expect(await list()).toMatchObject({ from: [], waiting: true });
    expect(await settings.get(me)).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(await save({ source: "people", show: false })).toMatchObject({ ok: true, saving: ["people"] });
    expect(at.record).toEqual(BROKEN[0]);
  });

  test("are put right by the member's next save, from what was last read of them", async () => {
    const own = communitySource(GROUP);
    const { at, save, settings } = server(hiding("people", own));
    await settings.get(me);
    at.change({
      search: { category: "news" },
      notifications: {
        sources: [
          { source: "people", show: 0 },
          { source: "messages", show: false },
        ],
        sound: 1,
      },
    });
    expect(await save({ source: "communities", badge: false })).toMatchObject({ ok: true, saving: [] });
    expect(at.record).toMatchObject({ search: { category: "news" }, notifications: { sound: 1 } });
    const { sources } = (at.record as { notifications: { sources: unknown[] } }).notifications;
    expect(sources).toHaveLength(4);
    for (const kept of [
      { source: "messages", show: false },
      { source: "people", show: false, badge: true },
      { source: own, show: false, badge: true },
      { source: "communities", show: true, badge: false },
    ])
      expect(sources).toContainEqual(kept);
  });

  test("too many of them are put right within the limit, and hide whom the member was shown as hidden", async () => {
    const { at, save, settings } = server(hiding("people"));
    await settings.get(me);
    at.change({ notifications: { sources: [{ source: "people", show: true }, ...many(500)] } });
    expect(await save({ source: "plugin:p3", badge: false })).toMatchObject({ ok: true, saving: [] });
    const { sources } = (at.record as { notifications: { sources: unknown[] } }).notifications;
    expect(sources).toHaveLength(500);
    expect(sources).toContainEqual({ source: "people", show: false, badge: true });
    expect(sources).toContainEqual({ source: "plugin:p3", show: true, badge: false });
    expect(await settings.get(me)).not.toHaveProperty("old");
  });
});
