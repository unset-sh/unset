// Turns on what a member keeps on their own data server. Each holds a database connection while servers answer, so a
// server may have one place at a time in a pool, and none has the last places: those are for members whose server is
// ours, which most are, and the very last for blocks and removals, wherever the member's server is, while they ask no
// other one. Who gets no place soon is told "busy", with nothing changed.
import type { Identity } from "../libs/atproto/identity.ts";
import { type LockNamespace, type LockPool, type Share, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { changeTime, inChangeTime } from "../shared/change-time.ts";
import type { HoldLock, TurnFor } from "../shared/documents/page-lease.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { within } from "../utils/within.ts";
import type { Stores } from "./stores.ts";

/** How long a turn waits for a place, which is a connection: longer than a change takes on a server that is well. Its wait
 * for the same member's other changes is not in it (../libs/postgres/lock.ts). A visit of the job, for whom nobody waits,
 * has longer. */
const PLACE_MS = 3_000;
const JOB_PLACE_MS = 10_000;
/** How long the look at where a member's repo is may take, which another server may have to answer. */
const LOOKUP_MS = 2_000;
/** The same before a removal, which is on record by then and still to be brought to the member's own server. */
const REMOVAL_LOOKUP_MS = 500;
/** Everyone whose server nobody could name shares one place. */
const UNKNOWN = "unknown";

export type TurnStores = Pick<Stores, "log"> & {
  readonly config: Pick<Stores["config"], "SIGN_UP_SERVER">;
  readonly identity: Pick<Identity, "pdsOf">;
};

/** What a kind of work leaves to others in its pool, and by which name it counts, when not among the requests. */
export type TurnKind = {
  /** Places it leaves free, besides the one that members on other servers leave to those on ours. */
  readonly leaves?: number;
  /** Blocks and removals leave none, so one place is theirs. */
  readonly removalsLeave?: number;
  /** Counted beside the requests, which may ask for a place of the same pool inside it. */
  readonly job?: boolean;
};

export type MemberTurns = ReturnType<typeof memberTurns>;

export function memberTurns({ log, config, identity }: TurnStores) {
  // Without a server of ours nobody can say whose are the others.
  const ours = config.SIGN_UP_SERVER === undefined ? undefined : new URL(config.SIGN_UP_SERVER).origin;

  async function serverOf(did: Did): Promise<string> {
    const found = identity.pdsOf(did).then(({ origin }) => origin);
    const left = (changeTime()?.deadlineAt ?? Infinity) - performance.now();
    // Nobody can say where it is, which the share is for.
    return within(
      found.catch(() => UNKNOWN),
      Math.max(0, Math.min(LOOKUP_MS, left)),
      UNKNOWN,
    );
  }

  /** Whether `did`'s server is another than ours, also when nobody says soon where it is. */
  const isElsewhere = async (did: Did): Promise<boolean> =>
    ours !== undefined && (await within(serverOf(did), REMOVAL_LOOKUP_MS, UNKNOWN)) !== ours;

  /** `toOurs`: whether members on other servers leave a place to those on ours. */
  async function shareOf(dids: readonly string[], leaves: number, job: boolean, toOurs: boolean): Promise<Share> {
    if (ours === undefined) return { servers: [], leaves };
    const asked = dids.map(parseDid).filter((did) => did !== null);
    const others = new Set(await Promise.all(asked.map(serverOf)));
    others.delete(ours);
    return {
      servers: [...others].map((server) => (job ? `job ${server}` : server)),
      leaves: leaves + (toOurs && others.size > 0 ? 1 : 0),
    };
  }

  /** `who`: the members whose servers a turn waits on, when its key does not say. */
  const turns =
    (
      lock: LockPool["pool"],
      namespace: LockNamespace,
      kind: TurnKind = {},
      who: (key: string) => readonly string[] = (key) => [key],
    ): HoldLock =>
    (key, work, onLost, about: TurnFor = {}) => {
      const { other, removal = false } = about;
      const leaves = removal ? (kind.removalsLeave ?? kind.leaves) : kind.leaves;
      const turn = async () => {
        const asked = [...who(key), ...(other === undefined ? [] : [other])];
        const share = await shareOf(asked, leaves ?? 0, kind.job === true, !removal || other !== undefined);
        return withAdvisoryLock({ pool: lock, log }, namespace, key, work, {
          keepAlive: true,
          queueMs: kind.job === true ? JOB_PLACE_MS : PLACE_MS,
          share,
          onLost,
        });
      };
      // A visit of the job may have much to go through, and has an end of its own.
      return kind.job === true ? turn() : inChangeTime(turn);
    };
  return Object.assign(turns, { isElsewhere });
}
