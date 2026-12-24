// New accounts earn trust (docs/domains.md, "New member limits"). A member starts limited for seven days after they
// joined unset, and the limits lift early once two of four ways add up. Only the resulting state is kept; the ways are
// worked out again on each review and never stored. A report holds a limited account until a moderator decides.
import type { Did } from "./identity/index.ts";

export const PROBATION_MS = 7 * 86_400_000;
export const WAYS_TO_LIFT = 2;
/** How long a review's answer stands before a gated action reviews again. */
export const REVIEW_EVERY_MS = 10 * 60_000;
/** Friends looked at for the friend way, newest first as the list gives them. */
export const FRIENDS_LOOKED_AT = 20;
/** Of those, how many are asked for their side, each a read at that person's own server. */
export const FRIENDS_ASKED = 5;

/** Public history elsewhere that counts: an account this old, with this many posts and followers. */
export const HISTORY = {
  ageMs: 90 * 86_400_000,
  posts: 10,
  followers: 10,
} as const;

/** What a limited member may do each day (UTC). Founding a community is closed to them. */
export const DAILY_LIMITS = { follow: 20, friend: 10, upload: 20 } as const;

export type Counted = keyof typeof DAILY_LIMITS;
export type Action = Counted | "found";

/** `held`: reported, so it lifts only on ways other than its page. `restricted`: a moderator's, lifted only by one. */
export type TrustState = "limited" | "held" | "restricted" | "lifted";
export type TrustRow = {
  readonly state: TrustState;
  readonly liftsAt: Date;
  readonly checkedAt: Date | null;
};

export type Standing =
  | { readonly limited: false }
  | {
      readonly limited: true;
      readonly reason: Reason;
      readonly liftsAt: Date | null;
    };

/** Why a member is limited: a new account, one held by a report, or one a moderator restricted. */
export type Reason = "new" | "reported" | "moderator";

export type NetworkHistory = {
  readonly since: Date;
  readonly posts: number;
  readonly followers: number;
};

export type Ways = {
  readonly strongSignIn: boolean;
  readonly networkHistory: boolean;
  readonly friend: boolean;
  readonly filledPage: boolean;
};

export type Review = { readonly standing: Standing; readonly ways: Ways };

export type Allowed = "ok" | "limited" | "unavailable";
/** `charged`: allowed, and one of today's allowance is spent. `ok`: allowed without a charge, so nothing to refund. */
export type Charged = Allowed | "charged";

export type TrustPorts = {
  readonly store: {
    get(did: Did): Promise<TrustRow | null>;
    /** Keeps `row` unless the member already has one, and answers the one kept. */
    start(did: Did, row: TrustRow): Promise<TrustRow>;
    /**
     * Sets the state of a member who is in one of the `from` states at that moment, and when they were reviewed if
     * given. Answers their row then; null, and nothing changed, when they are in another state or have no row.
     */
    move(did: Did, from: readonly TrustState[], to: TrustState, checkedAt?: Date): Promise<TrustRow | null>;
  };
  /** When the member first signed in to unset; null for an account that never did. */
  readonly joinedAt: (did: Did) => Promise<Date | null>;
  /** The count of `action` for a limited member on the UTC day of `at`, apart from the trust state, forgotten after. */
  readonly counter: {
    readonly spend: (did: Did, action: Counted, limit: number, at: Date) => Promise<boolean>;
    readonly refund: (did: Did, action: Counted, at: Date) => Promise<void>;
    readonly used: (did: Did, action: Counted, at: Date) => Promise<number>;
  };
  readonly signals: {
    /** A passkey or a proven authenticator app on their unset account. */
    strongSignIn(did: Did): Promise<boolean>;
    /** The account's public history on the network, from public data and not their PDS; null when it has none. */
    networkHistory(did: Did): Promise<NetworkHistory | null>;
    /** A published page with a name, a description and a card. */
    filledPage(did: Did): Promise<boolean>;
    /** Those the member's own friends list names. It is theirs to write, so a name on it proves nothing yet. */
    friends(did: Did): Promise<readonly Did[]>;
    /** Whether both of them accepted the friendship, each by their own record. */
    confirmed(did: Did, other: Did): Promise<boolean>;
  };
  readonly now: () => Date;
};

const NOT_LIMITED: Standing = { limited: false };
const NO_WAYS: Ways = {
  strongSignIn: false,
  networkHistory: false,
  friend: false,
  filledPage: false,
};

const seasoned = (history: NetworkHistory, at: Date) =>
  at.getTime() - history.since.getTime() >= HISTORY.ageMs &&
  history.posts >= HISTORY.posts &&
  history.followers >= HISTORY.followers;

const met = (answer: Promise<boolean>) => answer.catch(() => false);

export function createTrust(ports: TrustPorts) {
  const { store, now } = ports;

  const standingOf = (row: TrustRow): Standing =>
    row.state === "lifted"
      ? NOT_LIMITED
      : row.state === "limited"
        ? { limited: true, reason: "new", liftsAt: row.liftsAt }
        : {
            limited: true,
            reason: row.state === "held" ? "reported" : "moderator",
            liftsAt: null,
          };

  /** The member's row, made on first sight; null for an account that never joined unset. */
  async function rowOf(did: Did): Promise<TrustRow | null> {
    const kept = await store.get(did);
    const row = kept ?? (await first(did));
    if (row === null) return null;
    if (row.state === "limited" && now() >= row.liftsAt) {
      return moved(did, row, "lifted");
    }
    return row;
  }

  /** `row` moved to `to`, unless something else changed its state since it was read: then the row as that left it. */
  async function moved(did: Did, row: TrustRow, to: TrustState, checkedAt?: Date): Promise<TrustRow> {
    return (await store.move(did, [row.state], to, checkedAt)) ?? (await store.get(did)) ?? row;
  }

  async function first(did: Did): Promise<TrustRow | null> {
    const joined = await ports.joinedAt(did);
    if (joined === null) return null;
    const liftsAt = new Date(joined.getTime() + PROBATION_MS);
    return store.start(did, {
      state: now() >= liftsAt ? "lifted" : "limited",
      liftsAt,
      checkedAt: null,
    });
  }

  async function standing(did: Did): Promise<Standing> {
    const row = await rowOf(did);
    return row === null ? NOT_LIMITED : standingOf(row);
  }

  /** Whether `did` joined unset at least as long ago as new accounts are limited for, and is not limited now. */
  async function established(did: Did): Promise<boolean> {
    const joined = await ports.joinedAt(did);
    if (joined === null || now().getTime() - joined.getTime() < PROBATION_MS) return false;
    return !(await standing(did)).limited;
  }

  async function waysOf(did: Did): Promise<Ways> {
    const friend = async () => {
      const friends = (await ports.signals.friends(did)).filter((each) => each !== did).slice(0, FRIENDS_LOOKED_AT);
      let asked = 0;
      for (const each of friends) {
        if (!(await met(established(each)))) continue;
        if (await met(ports.signals.confirmed(did, each))) return true;
        asked += 1;
        if (asked === FRIENDS_ASKED) break;
      }
      return false;
    };
    const [strongSignIn, networkHistory, hasFriend, filledPage] = await Promise.all([
      met(ports.signals.strongSignIn(did)),
      met(ports.signals.networkHistory(did).then((history) => history !== null && seasoned(history, now()))),
      met(friend()),
      met(ports.signals.filledPage(did)),
    ]);
    return { strongSignIn, networkHistory, friend: hasFriend, filledPage };
  }

  async function reviewRow(did: Did, row: TrustRow): Promise<Review> {
    if (row.state === "lifted") return { standing: NOT_LIMITED, ways: NO_WAYS };
    if (row.state === "restricted") return { standing: standingOf(row), ways: NO_WAYS };
    const seen = await waysOf(did);
    const counted = row.state === "held" ? { ...seen, filledPage: false } : seen;
    const count = Object.values(counted).filter(Boolean).length;
    // A report or a moderator may have come while the ways were looked at, and then their word stands.
    const next = await moved(did, row, count >= WAYS_TO_LIFT ? "lifted" : row.state, now());
    // The moment of a report would tell the member who sent it, so until their seven days are over a held member is told
    // what any new member is.
    if (next.state === "held" && now() < next.liftsAt)
      return { standing: standingOf({ ...next, state: "limited" }), ways: seen };
    return { standing: standingOf(next), ways: counted };
  }

  /**
   * The member's standing after looking at the ways again now, and which ways are met, as the member may be told: a
   * report that holds them shows once the seven days are over.
   */
  async function review(did: Did): Promise<Review> {
    const row = await rowOf(did);
    return row === null ? { standing: NOT_LIMITED, ways: NO_WAYS } : reviewRow(did, row);
  }

  /** The standing a gated action goes by: reviewed again when the last review is older than REVIEW_EVERY_MS. */
  async function current(did: Did): Promise<Standing> {
    const row = await rowOf(did);
    if (row === null) return NOT_LIMITED;
    const stale = row.checkedAt === null || now().getTime() - row.checkedAt.getTime() >= REVIEW_EVERY_MS;
    return (row.state === "limited" || row.state === "held") && stale
      ? (await reviewRow(did, row)).standing
      : standingOf(row);
  }

  return {
    standing,
    review,

    /** Whether the member shows as a new member: limited as a new account, reported or not. False when unknown. */
    async newcomer(did: Did): Promise<boolean> {
      const now = await standing(did).catch(() => NOT_LIMITED);
      return now.limited && now.reason !== "moderator";
    },

    /** Whether the member may do `action` now, spending one of today's allowance when they are limited. */
    async allow(did: Did, action: Action, at: Date = now()): Promise<Charged> {
      try {
        if (!(await current(did)).limited) return "ok";
        if (action === "found") return "limited";
        return (await ports.counter.spend(did, action, DAILY_LIMITS[action], at)) ? "charged" : "limited";
      } catch {
        return "unavailable";
      }
    },

    /** Gives back what `allow` charged for an action that then failed; `at` is the moment it was charged for. */
    async refund(did: Did, action: Action, at: Date): Promise<void> {
      if (action === "found") return;
      // The port logs its own failure; an allowance not given back only renews the next day.
      // ast-grep-ignore: no-silent-catch
      await ports.counter.refund(did, action, at).catch(() => undefined);
    },

    /** Whether the member may start a conversation with someone; `followedBy` answers whether that person follows them. */
    async mayMessage(did: Did, followedBy: () => Promise<boolean>): Promise<Allowed> {
      try {
        if (!(await current(did)).limited) return "ok";
        return (await followedBy()) ? "ok" : "limited";
      } catch {
        return "unavailable";
      }
    },

    /** Today's use of each allowance by a limited member; null when its count could not be read, which is not zero. */
    async used(did: Did): Promise<Record<Counted, number | null>> {
      const actions = Object.keys(DAILY_LIMITS) as Counted[];
      const at = now();
      const counts = await Promise.all(actions.map((action) => ports.counter.used(did, action, at).catch(() => null)));
      return Object.fromEntries(actions.map((action, i) => [action, counts[i] ?? null])) as Record<
        Counted,
        number | null
      >;
    },

    /**
     * A report about the member: a limited account is held, an established one is left as it is. One that was limited
     * when the report came is held even when its limits lift at that very moment.
     */
    async hold(did: Did): Promise<void> {
      const row = await rowOf(did);
      if (row === null || row.state !== "limited") return;
      await store.move(did, ["limited", "lifted"], "held");
    },

    /** A moderator puts the member back under the limits, until a moderator lifts them. */
    async restrict(did: Did): Promise<void> {
      if ((await rowOf(did)) === null) return;
      await store.move(did, ["limited", "held", "lifted"], "restricted");
    },

    /** A moderator lifts the member's limits, whatever held them. */
    async release(did: Did): Promise<void> {
      if ((await rowOf(did)) === null) return;
      await store.move(did, ["limited", "held", "restricted"], "lifted");
    },
  };
}

/**
 * Whether an account joined unset at least as long ago as new ones are limited for, and neither a report nor a moderator
 * holds it. One that never joined is not, though it is under no limits. Only reads, so a page view may ask.
 */
export function createSettled(ports: {
  readonly joinedAt: TrustPorts["joinedAt"];
  readonly get: TrustPorts["store"]["get"];
  readonly now?: () => Date;
}) {
  const { joinedAt, get, now = () => new Date() } = ports;
  return async (did: Did): Promise<boolean> => {
    const joined = await joinedAt(did);
    if (joined === null || now().getTime() - joined.getTime() < PROBATION_MS) return false;
    const state = (await get(did))?.state;
    return state !== "held" && state !== "restricted";
  };
}

export type Trust = ReturnType<typeof createTrust>;
