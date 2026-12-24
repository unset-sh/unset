import { describe, expect, test } from "bun:test";
import type { Did } from "./identity/index.ts";
import {
  createSettled,
  createTrust,
  DAILY_LIMITS,
  type NetworkHistory,
  type TrustPorts,
  type TrustRow,
  type TrustState,
} from "./trust.ts";

const NEW = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const FRIEND = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const OTHER = "did:plc:cccccccccccccccccccccccc" as Did;
const DAY = 86_400_000;
const NOW = new Date("2026-12-10T12:00:00Z");
const SEASONED = {
  since: new Date("2024-01-01T00:00:00Z"),
  posts: 300,
  followers: 40,
};

type Signals = {
  strong?: boolean;
  history?: boolean | NetworkHistory;
  page?: boolean;
  friends?: readonly Did[] | (() => Promise<readonly Did[]>);
  /** Those who confirmed the friendship from their side; everyone listed when not given. */
  confirmed?: readonly Did[];
};

function setup(options: {
  joined?: Record<string, Date | null>;
  rows?: Record<string, TrustRow>;
  signals?: Signals;
  /** Runs after a caller read the row and before it moves it `to` another state. */
  beforeMove?: (to: TrustRow["state"], rows: Map<string, TrustRow>) => void;
}) {
  const rows = new Map(Object.entries(options.rows ?? {}));
  const used = new Map<string, number>();
  let clock = NOW;
  const signals = options.signals ?? {};
  const ports: TrustPorts = {
    store: {
      get: async (did) => rows.get(did) ?? null,
      start: async (did, row) => {
        if (!rows.has(did)) rows.set(did, row);
        return rows.get(did) as TrustRow;
      },
      move: async (did, from, to, checkedAt) => {
        options.beforeMove?.(to, rows);
        const row = rows.get(did);
        if (row === undefined || !from.includes(row.state)) return null;
        const next = { ...row, state: to, checkedAt: checkedAt ?? row.checkedAt };
        rows.set(did, next);
        return next;
      },
    },
    joinedAt: async (did) => (options.joined ?? {})[did] ?? null,
    counter: {
      spend: async (did, action, limit) => {
        const key = `${did}:${action}`;
        const next = (used.get(key) ?? 0) + 1;
        if (next > limit) return false;
        used.set(key, next);
        return true;
      },
      refund: async (did, action) => {
        const key = `${did}:${action}`;
        used.set(key, Math.max(0, (used.get(key) ?? 0) - 1));
      },
      used: async (did, action) => used.get(`${did}:${action}`) ?? 0,
    },
    signals: {
      strongSignIn: async () => signals.strong ?? false,
      networkHistory: async () =>
        signals.history === true
          ? SEASONED
          : signals.history === false || signals.history === undefined
            ? null
            : signals.history,
      filledPage: async () => signals.page ?? false,
      friends: async () => (typeof signals.friends === "function" ? signals.friends() : (signals.friends ?? [])),
      confirmed: async (_did, other) => signals.confirmed?.includes(other) ?? true,
    },
    now: () => clock,
  };
  return {
    trust: createTrust(ports),
    rows,
    advance: (ms: number) => (clock = new Date(clock.getTime() + ms)),
  };
}

const JOINED = new Date(NOW.getTime() - 60_000);
const joinedToday: Record<string, Date> = { [NEW]: JOINED };

describe("new accounts earn trust", () => {
  test("an account that joined today starts limited, and lifts seven days after it joined", async () => {
    const { trust, rows, advance } = setup({ joined: joinedToday });
    const first = await trust.standing(NEW);
    expect(first).toEqual({
      limited: true,
      reason: "new",
      liftsAt: new Date(JOINED.getTime() + 7 * DAY),
    });
    expect(rows.get(NEW)?.state).toBe("limited");
    advance(7 * DAY);
    expect(await trust.standing(NEW)).toEqual({ limited: false });
    expect(rows.get(NEW)?.state).toBe("lifted");
  });

  test("a member who joined over seven days ago is not limited, and an account that never joined is not either", async () => {
    const { trust, rows } = setup({
      joined: { [NEW]: new Date(NOW.getTime() - 30 * DAY) },
    });
    expect(await trust.standing(NEW)).toEqual({ limited: false });
    expect(rows.get(NEW)?.state).toBe("lifted");
    expect(await trust.standing(OTHER)).toEqual({ limited: false });
    expect(rows.has(OTHER)).toBe(false);
  });

  test("one signal is not enough; two lift the limits early", async () => {
    const one = setup({ joined: joinedToday, signals: { strong: true } });
    expect((await one.trust.review(NEW)).standing.limited).toBe(true);
    const two = setup({
      joined: joinedToday,
      signals: { strong: true, history: true },
    });
    expect((await two.trust.review(NEW)).standing).toEqual({ limited: false });
    expect(two.rows.get(NEW)?.state).toBe("lifted");
  });

  test("a friend counts only when they are established themselves", async () => {
    const joined = {
      ...joinedToday,
      [FRIEND]: new Date(NOW.getTime() - 60 * DAY),
      [OTHER]: JOINED,
    };
    const fresh = setup({ joined, signals: { page: true, friends: [OTHER] } });
    expect((await fresh.trust.review(NEW)).standing.limited).toBe(true);
    const settled = setup({
      joined,
      signals: { page: true, friends: [OTHER, FRIEND] },
    });
    expect((await settled.trust.review(NEW)).standing.limited).toBe(false);
  });

  test("a friend who never joined unset does not count", async () => {
    const { trust } = setup({ joined: joinedToday, signals: { page: true, friends: [OTHER] } });
    const { standing, ways } = await trust.review(NEW);
    expect([ways.friend, standing.limited]).toEqual([false, true]);
  });

  test("a friend who only this member's list names does not count", async () => {
    const joined = { ...joinedToday, [FRIEND]: new Date(NOW.getTime() - 60 * DAY) };
    const { trust } = setup({ joined, signals: { page: true, friends: [FRIEND], confirmed: [] } });
    const { standing, ways } = await trust.review(NEW);
    expect([ways.friend, standing.limited]).toEqual([false, true]);
  });

  test("a friend counts from seven days after they joined, however early their own limits lifted", async () => {
    const early = { state: "lifted" as const, liftsAt: new Date(JOINED.getTime() + 7 * DAY), checkedAt: NOW };
    const { trust } = setup({
      joined: { ...joinedToday, [FRIEND]: JOINED },
      rows: { [FRIEND]: early },
      signals: { page: true, friends: [FRIEND] },
    });
    expect((await trust.review(NEW)).ways.friend).toBe(false);
  });

  test("a friend who is limited again does not count, however long they have been here", async () => {
    const joined = { ...joinedToday, [FRIEND]: new Date(NOW.getTime() - 60 * DAY) };
    const { trust } = setup({ joined, signals: { page: true, friends: [FRIEND] } });
    await trust.restrict(FRIEND);
    expect((await trust.review(NEW)).ways.friend).toBe(false);
  });

  test("a report that lands during a review holds, whether or not the review would lift the limits", async () => {
    for (const strong of [false, true]) {
      const listed = Promise.withResolvers<readonly Did[]>();
      const { trust, rows } = setup({
        joined: joinedToday,
        signals: { page: true, strong, friends: () => listed.promise },
      });
      const review = trust.review(NEW);
      await Bun.sleep(1);
      await trust.hold(NEW);
      listed.resolve([]);
      expect((await review).standing.limited).toBe(true);
      expect(rows.get(NEW)?.state).toBe("held");
    }
  });

  test("a report holds a member whose limits lift while it is being noted", async () => {
    const { trust, rows } = setup({
      joined: joinedToday,
      beforeMove: (_to, kept) => kept.set(NEW, { ...(kept.get(NEW) as TrustRow), state: "lifted" }),
    });
    await trust.hold(NEW);
    expect(rows.get(NEW)?.state).toBe("held");
  });

  test("at most five friends are asked for their side of the friendship", async () => {
    const friends = [..."defghij"].map((letter) => `did:plc:${letter.repeat(24)}` as Did);
    const joined = Object.fromEntries(friends.map((each) => [each, new Date(NOW.getTime() - 60 * DAY)]));
    const way = async (confirmed: Did | undefined) => {
      const signals = { friends, confirmed: confirmed === undefined ? [] : [confirmed] };
      return (await setup({ joined: { ...joined, ...joinedToday }, signals }).trust.review(NEW)).ways.friend;
    };
    expect([await way(friends[4]), await way(friends[5])]).toEqual([true, false]);
  });

  test("history elsewhere counts only when the account is old enough and has posts and followers", async () => {
    const cases = [
      [SEASONED, true],
      [{ ...SEASONED, since: new Date(NOW.getTime() - 30 * DAY) }, false],
      [{ ...SEASONED, posts: 3 }, false],
      [{ ...SEASONED, followers: 2 }, false],
    ] as const;
    for (const [history, counts] of cases) {
      const { trust } = setup({ joined: joinedToday, signals: { history } });
      expect((await trust.review(NEW)).ways.networkHistory).toBe(counts);
    }
  });

  test("a review says which ways are met, so the app can say how to lift the rest", async () => {
    const { trust } = setup({
      joined: joinedToday,
      signals: { history: true },
    });
    expect((await trust.review(NEW)).ways).toEqual({
      strongSignIn: false,
      networkHistory: true,
      friend: false,
      filledPage: false,
    });
  });

  test("a report holds an account: no lift after seven days, and its page no longer counts", async () => {
    const { trust, advance } = setup({
      joined: joinedToday,
      signals: { page: true, strong: true },
    });
    await trust.standing(NEW);
    await trust.hold(NEW);
    expect(await trust.standing(NEW)).toEqual({
      limited: true,
      reason: "reported",
      liftsAt: null,
    });
    expect((await trust.review(NEW)).standing.limited).toBe(true);
    advance(30 * DAY);
    expect((await trust.standing(NEW)).limited).toBe(true);
  });

  test("a review tells a member nothing of a report until their seven days are over", async () => {
    const { trust, rows, advance } = setup({ joined: joinedToday, signals: { page: true } });
    const before = await trust.review(NEW);
    expect(before.ways.filledPage).toBe(true);
    await trust.hold(NEW);
    expect(await trust.review(NEW)).toEqual(before);
    expect(rows.get(NEW)?.state).toBe("held");
    advance(7 * DAY);
    const after = await trust.review(NEW);
    expect(after.standing).toEqual({ limited: true, reason: "reported", liftsAt: null });
    expect(after.ways.filledPage).toBe(false);
  });

  test("a held account still lifts on two signals other than its page", async () => {
    const { trust } = setup({
      joined: joinedToday,
      signals: { strong: true, history: true },
    });
    await trust.hold(NEW);
    expect((await trust.review(NEW)).standing).toEqual({ limited: false });
  });

  test("a report about an established member changes nothing; a moderator can put them back under the limits", async () => {
    const old = { [NEW]: new Date(NOW.getTime() - 60 * DAY) };
    const { trust } = setup({ joined: old });
    await trust.hold(NEW);
    expect(await trust.standing(NEW)).toEqual({ limited: false });
    await trust.restrict(NEW);
    expect(await trust.standing(NEW)).toEqual({
      limited: true,
      reason: "moderator",
      liftsAt: null,
    });
  });

  test("a new member shows as one, reported or not; a moderator's restriction does not show", async () => {
    const { trust } = setup({
      joined: { ...joinedToday, [FRIEND]: new Date(NOW.getTime() - 60 * DAY) },
    });
    expect(await trust.newcomer(NEW)).toBe(true);
    await trust.hold(NEW);
    expect(await trust.newcomer(NEW)).toBe(true);
    await trust.restrict(FRIEND);
    expect(await trust.newcomer(FRIEND)).toBe(false);
    expect(await trust.newcomer(OTHER)).toBe(false);
  });

  test("a moderator's restriction does not lift on the ways, only by a moderator", async () => {
    const { trust } = setup({
      joined: joinedToday,
      signals: { strong: true, history: true },
    });
    await trust.restrict(NEW);
    expect((await trust.review(NEW)).standing.limited).toBe(true);
    expect(await trust.allow(NEW, "found")).toBe("limited");
    await trust.release(NEW);
    expect(await trust.standing(NEW)).toEqual({ limited: false });
  });

  test("a limited member is charged a daily allowance; an established one is never counted", async () => {
    const { trust } = setup({
      joined: { ...joinedToday, [FRIEND]: new Date(NOW.getTime() - 60 * DAY) },
    });
    for (let i = 0; i < DAILY_LIMITS.friend; i += 1) expect(await trust.allow(NEW, "friend")).toBe("charged");
    expect(await trust.allow(NEW, "friend")).toBe("limited");
    await trust.refund(NEW, "friend", NOW);
    expect(await trust.allow(NEW, "friend")).toBe("charged");
    for (let i = 0; i < DAILY_LIMITS.friend + 5; i += 1) expect(await trust.allow(FRIEND, "friend")).toBe("ok");
  });

  test("once the limits lift, an action says it was not charged, so its failure has nothing to give back", async () => {
    const { trust, advance } = setup({ joined: joinedToday });
    expect(await trust.allow(NEW, "upload")).toBe("charged");
    advance(8 * DAY);
    expect(await trust.allow(NEW, "upload")).toBe("ok");
  });

  test("a limited member cannot found a community, nor message someone who does not follow them", async () => {
    const { trust } = setup({ joined: joinedToday });
    expect(await trust.allow(NEW, "found")).toBe("limited");
    expect(await trust.mayMessage(NEW, async () => false)).toBe("limited");
    expect(await trust.mayMessage(NEW, async () => true)).toBe("ok");
  });

  test("when the trust state cannot be read, a limited action is refused as unavailable", async () => {
    const { trust } = setup({ joined: joinedToday });
    const broken = createTrust({
      ...({} as TrustPorts),
      store: {
        get: async () => {
          throw new Error("down");
        },
        start: async () => {
          throw new Error("down");
        },
        move: async () => null,
      },
      joinedAt: async () => NOW,
      counter: {
        spend: async () => true,
        refund: async () => undefined,
        used: async () => 0,
      },
      signals: {
        strongSignIn: async () => false,
        networkHistory: async () => null,
        filledPage: async () => false,
        friends: async () => [],
        confirmed: async () => false,
      },
      now: () => NOW,
    });
    expect(await broken.allow(NEW, "follow")).toBe("unavailable");
    expect(await broken.mayMessage(NEW, async () => false)).toBe("unavailable");
    expect(await trust.allow(NEW, "follow")).toBe("charged");
  });

  test("a counter that cannot count refuses a limited member as unavailable", async () => {
    const { trust } = setup({ joined: joinedToday });
    const counting = createTrust({
      store: {
        get: async () => null,
        start: async (_did, row) => row,
        move: async () => null,
      },
      joinedAt: async () => JOINED,
      counter: {
        spend: async () => {
          throw new Error("down");
        },
        refund: async () => undefined,
        used: async () => 0,
      },
      signals: {
        strongSignIn: async () => false,
        networkHistory: async () => null,
        filledPage: async () => false,
        friends: async () => [],
        confirmed: async () => false,
      },
      now: () => NOW,
    });
    expect(await counting.allow(NEW, "upload")).toBe("unavailable");
    expect(await trust.allow(NEW, "upload")).toBe("charged");
  });

  test("today's use that cannot be read is unknown, not zero", async () => {
    const trust = createTrust({
      ...({} as TrustPorts),
      counter: {
        spend: async () => true,
        refund: async () => undefined,
        used: async (_did, action) => {
          if (action === "friend") throw new Error("down");
          return action === "follow" ? 3 : 0;
        },
      },
      now: () => NOW,
    });
    expect(await trust.used(NEW)).toEqual({ follow: 3, friend: null, upload: 0 });
  });

  test("a signal that fails to answer counts as not met", async () => {
    const { trust } = setup({ joined: joinedToday, signals: { strong: true } });
    const flaky = createTrust({
      store: {
        get: async () => null,
        start: async (_did, row) => row,
        move: async () => null,
      },
      joinedAt: async () => JOINED,
      counter: {
        spend: async () => true,
        refund: async () => undefined,
        used: async () => 0,
      },
      signals: {
        strongSignIn: async () => true,
        networkHistory: async () => {
          throw new Error("down");
        },
        filledPage: async () => false,
        friends: async () => [],
        confirmed: async () => false,
      },
      now: () => NOW,
    });
    expect((await flaky.review(NEW)).standing.limited).toBe(true);
    expect((await trust.review(NEW)).standing.limited).toBe(true);
  });
});

describe("whether an account is settled", () => {
  const AT = new Date("2026-12-01T00:00:00Z");
  const days = (n: number) => new Date(AT.getTime() - n * 86_400_000);
  const ask = (joined: Date | null, state?: TrustState) =>
    createSettled({
      joinedAt: async () => joined,
      get: async () => (state === undefined ? null : { state, liftsAt: AT, checkedAt: null }),
      now: () => AT,
    })("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did);

  test("one that never joined unset is not, though its page is under no limits", async () => {
    expect(await ask(null)).toBe(false);
  });

  test("one is seven days after it joined, unless a report or a moderator holds it", async () => {
    expect(await ask(days(6), "limited")).toBe(false);
    // The limits lifted early, which a few accounts can do for one another.
    expect(await ask(days(6), "lifted")).toBe(false);
    expect(await ask(days(8), "lifted")).toBe(true);
    // Its row still says limited until something asks, and it may have none yet.
    expect(await ask(days(8), "limited")).toBe(true);
    expect(await ask(days(8))).toBe(true);
    expect(await ask(days(8), "held")).toBe(false);
    expect(await ask(days(8), "restricted")).toBe(false);
  });
});
