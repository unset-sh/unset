// Plugins' stored values in the member's own data server (libs/atproto/pds/plugin-spaces.ts), one space for each plugin
// and author. Whether a plugin may run or write is Postgres's alone: nothing read from a space gives a permission.
// The values outlive the installation, so deleting them is a step of its own, which needs neither the plugin, the
// catalogue nor the runner.
import type { AccountUser, Did } from "../../shared/identity/index.ts";
import { localQueue, MAX_DATA_BYTES, type PluginId, SETTINGS_KEY, type ValueStore } from "./broker.ts";

export type SpaceContents<Fence> = {
  /** What a write names, so that of all writes built on one read a single one lands. */
  readonly fence: Fence;
  /**
   * Each record's value by its key, as the data server sent it. Undefined for a record without the value it has to hold,
   * as another app can write one: its key is there all the same.
   */
  readonly values: ReadonlyMap<string, unknown>;
};
export type SpaceChange =
  | { readonly op: "put"; readonly rkey: string; readonly value: object; readonly held: boolean }
  | { readonly op: "delete"; readonly rkey: string };

/** The plugins' spaces on one member's data server. Each throws when it cannot answer. */
export type PluginSpaces<Fence = unknown> = {
  /** The key of every plugin space the member has, to the last page; throws rather than answer some of them. */
  readonly keys: (member: Did) => Promise<readonly string[]>;
  /**
   * Null when there is no such space. The fence is null when an erasure of the account took it and stopped before the
   * values: they are the member's to export and delete, and no plugin's. Where the data server does not say that its list
   * ended, this is what it named, not `whole`; the other methods throw then.
   */
  readonly read: (
    member: Did,
    key: string,
  ) => Promise<(SpaceContents<Fence | null> & { readonly whole?: false }) | null>;
  /** As `read`, of the keys alone and at most `most` of them: no value is asked for, so it answers however much is there. */
  readonly readKeys: (
    member: Did,
    key: string,
    most: number,
  ) => Promise<{ readonly fence: Fence | null; readonly keys: ReadonlySet<string> } | null>;
  /**
   * As `read`, of the value under `rkey` alone; undefined when there is no such record. Throws for one without its value.
   * No other value is asked for.
   */
  readonly readOne: (
    member: Did,
    key: string,
    rkey: string,
  ) => Promise<{ readonly fence: Fence | null; readonly value: unknown } | null>;
  /** As `read`, making the space and its fence first when they are not there; throws for values without a fence. */
  readonly open: (member: Did, key: string) => Promise<SpaceContents<Fence>>;
  /** Gives values without a fence one again. Only for deleting them, once that is on record. */
  readonly refence: (member: Did, key: string) => Promise<void>;
  /** Makes every change or none; `superseded` when another write came after `fence` was read. */
  readonly change: (
    member: Did,
    key: string,
    fence: Fence,
    changes: readonly SpaceChange[],
  ) => Promise<"made" | "superseded">;
};

/** Which plugins' values are being deleted (libs/postgres/plugin-deletions.ts): a stopped deletion shows nowhere else. */
export type PluginDeletions = {
  /** Answers which one it is, for its end. Throws when the account is gone or being erased. */
  readonly begin: (who: AccountUser, key: string) => Promise<string>;
  /**
   * Whether the one that `begin` answered with is still on record, one that began after it is, or none: then a later one
   * has ended. Throws when there is none because the account is gone or being erased.
   */
  readonly stands: (who: AccountUser, key: string, begun: string) => Promise<"own" | "newer" | "ended">;
  /** Leaves one that began after it on record. */
  readonly end: (member: Did, key: string, begun: string) => Promise<void>;
  readonly keys: (member: Did) => Promise<ReadonlySet<string>>;
};

/** Whose write it is: the member's own options, or a value a plugin stores. */
export type Writer = "member" | "plugins";

/**
 * Writes made in one member's data server in an hour: by all their plugins together, and of the options they choose
 * themselves, which no plugin can use up. The server counts points for the whole account: 5,000 an hour and 35,000 a day
 * (@atproto/pds 0.6.0 rate-limits.js), shared with everything else the member saves. A write costs 6 (two records made and
 * one deleted) and is sent twice at most, so both take at most 1,800 points an hour and, sent once each, 21,600 a day.
 */
export const VALUE_WRITES_PER_HOUR: Readonly<Record<Writer, number>> = { plugins: 100, member: 50 };

/**
 * What one part of `listed` and all of `kept` read of one member's spaces: another app with the grant can have made
 * thousands, and the answers are held in memory together. Far more than plugins could be installed.
 */
export const MAX_KEPT_SPACES = 100;
export const MAX_EXPORTED_SPACES = 1000;
const MAX_KEPT_BYTES = 16 * 1024 * 1024;
const READS_AT_ONCE = 4;
const FIRST_DELETIONS = MAX_KEPT_SPACES - READS_AT_ONCE;
/** After this no further space is read: web waits half a minute for an answer. */
const KEPT_MS = 20_000;
/** After this `kept` begins no further space, so the last ones, 15 seconds at most, end within web's half minute. */
const EXPORT_MS = 14_000;

/** Deletes in one batch at most; the batch holds the fence's own writes as well (com.atproto.space.applyWrites takes 200). */
const DELETES_PER_BATCH = 190;
/** How often a deletion starts over because something was written meanwhile, or goes on with what one batch left. */
const DELETION_TRIES = 100;
/** How long one deletion goes on when nothing else ends it: past it, the member's data server is too slow to wait for. */
const DELETION_MS = 60_000;

/** Yes for `ms` from now. */
const within = (ms: number) => {
  const until = performance.now() + ms;
  return () => Promise.resolve(performance.now() < until);
};

/** The options the member chose, which the plugin's own keys cannot name: those all start with `k.`. */
const OPTIONS = "settings";
const OWN = "k.";

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
/** What a data server takes in a key (atproto.com/specs/record-key), and so in an author's DID here. */
const AUTHOR = /^did:[a-z]+:[A-Za-z0-9._:-]+$/;
const MAX_KEY = 512;

/** A plugin's space key; null for an author whose DID no key can hold, such as a did:web with a port. */
export const spaceKeyOf = ({ author, name }: PluginId): string | null => {
  const key = `${name}:${author}`;
  return NAME.test(name) && AUTHOR.test(author) && key.length <= MAX_KEY ? key : null;
};

/** The plugin a space key names; null when it is not one of ours, and then no plugin is given it. */
export const pluginOf = (key: string): PluginId | null => {
  const at = key.indexOf(":");
  const plugin = { name: key.slice(0, at), author: key.slice(at + 1) };
  return at > 0 && spaceKeyOf(plugin) === key ? plugin : null;
};

const keyFor = (plugin: PluginId): string => {
  const key = spaceKeyOf(plugin);
  if (key === null) throw new Error("plugin space: no key for this author");
  return key;
};

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What is kept for a member under one space key, without the values. */
export type ListedValues = {
  readonly key: string;
  /** Null when the key names no plugin of ours. */
  readonly plugin: PluginId | null;
  /** A deletion of it, or of the whole account, began and has not finished: no plugin has it until it has. */
  readonly deleting: boolean;
};
export type KeptValues = ListedValues & {
  /** Each value by its record key, as the data server holds it. */
  readonly values: Readonly<Record<string, unknown>>;
  /** The data server did not say that these are all, or a record there has no value. */
  readonly whole?: false;
};

export type SpaceValuePorts<Fence> = {
  readonly spaces: PluginSpaces<Fence>;
  readonly deletions: PluginDeletions;
  /** Counts one write and answers whether it is within VALUE_WRITES_PER_HOUR (libs/valkey). */
  readonly countWrite: (member: Did, writer: Writer) => Promise<boolean>;
};

export function createSpaceValues<Fence>({ spaces, deletions, countWrite }: SpaceValuePorts<Fence>) {
  // One process's writes for a plugin go one after another, so they do not refuse each other; another process's are
  // what the fence is for.
  const inTurn = localQueue();
  const rkeyOf = (key: string) => (key === SETTINGS_KEY ? OPTIONS : OWN + key);
  const isDeleting = async (member: Did, key: string) => (await deletions.keys(member)).has(key);

  const store: ValueStore = {
    async read(member, plugin, key) {
      const held = await spaces.readOne(member, keyFor(plugin), rkeyOf(key));
      if (held?.fence === null) throw new Error("plugin space: not all deleted by an erasure");
      // Asked after the value was read, so none is given out once their deletion is on record.
      if (await isDeleting(member, keyFor(plugin))) throw new Error("plugin space: being deleted");
      return isObject(held?.value) ? held.value : undefined;
    },

    write: (member, plugin, key, value, allowed) => {
      const space = keyFor(plugin);
      const rkey = rkeyOf(key);
      return inTurn(`${member}/${space}`, async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const { fence, values } = await spaces.open(member, space);
          // Not written over: it is another app's, and goes only when the member deletes what is stored here.
          if (values.has(rkey) && values.get(rkey) === undefined)
            throw new Error("plugin space: a record without its value");
          const after = Object.fromEntries([...values, [rkey, value]]);
          if (new TextEncoder().encode(JSON.stringify(after)).length > MAX_DATA_BYTES) return "too_large";
          if (!(await countWrite(member, key === SETTINGS_KEY ? "member" : "plugins"))) return "rate_limited";
          // Last, and after the fence was read: a deletion or a removal that these do not see yet passes the fence after
          // it, and the write is then refused.
          if (await isDeleting(member, space)) throw new Error("plugin space: being deleted");
          if (!(await allowed())) return "denied";
          const change = { op: "put", rkey, value, held: values.has(rkey) } as const;
          if ((await spaces.change(member, space, fence, [change])) === "made") return "ok";
        }
        throw new Error("plugin space: other writes came first");
      });
    },
  };

  /**
   * Those of the member's spaces that have something in them or a deletion unfinished, with what `look` found there, until
   * `full`: the first part of them, or the one that comes `after` a key. `more`: not every space was looked at. `next`
   * is the key to go on after, and is there whenever there is more and `full` never said yes.
   *
   * The order is by the key alone, so that nobody misses a space for what happens between two parts. Unfinished deletions
   * come before all others in the first part and have their place in that order as well: one that begins or ends
   * meanwhile is at its place, and one listed first may be listed twice. A space made meanwhile at a place that was
   * passed is in the list asked for anew.
   */
  const eachSpace = async <Found extends { readonly fence: Fence | null | undefined; readonly empty: boolean }>(
    member: Did,
    look: (key: string) => Promise<Found>,
    {
      after,
      most = MAX_KEPT_SPACES,
      full = () => false,
    }: { readonly after?: string | undefined; readonly most?: number; readonly full?: () => boolean } = {},
  ) => {
    const inTime = within(KEPT_MS);
    const [keys, deleting] = await Promise.all([spaces.keys(member), deletions.keys(member)]);
    const one = async (key: string) => {
      const { fence, empty, ...held } = await look(key);
      return { empty, entry: { key, plugin: pluginOf(key), deleting: deleting.has(key) || fence === null, ...held } };
    };
    // Those a plugin can have come before the others, so spaces of any other name never crowd one out.
    const isOurs = (key: string) => pluginOf(key) !== null;
    const passed = (key: string) => after !== undefined && (isOurs(key) === isOurs(after) ? key <= after : isOurs(key));
    // A deletion on record may have no space left, and can be finished only from this list.
    const sorted = [...new Set([...keys, ...deleting])].toSorted();
    const inOrder = [...sorted.filter(isOurs), ...sorted.filter((key) => !isOurs(key))];
    // Some places are left for the order itself, or a part of deletions alone would have no key to go on after.
    const first = after === undefined ? inOrder.filter((key) => deleting.has(key)).slice(0, FIRST_DELETIONS) : [];
    const all = [...new Set([...first, ...inOrder.filter((key) => !passed(key))])];
    const wanted = all.slice(0, most);
    const looked: Awaited<ReturnType<typeof one>>[] = [];
    for (let from = 0; from < wanted.length && !full(); from += READS_AT_ONCE) {
      if (!(await inTime())) throw new Error("plugin space: not all read in time");
      looked.push(...(await Promise.all(wanted.slice(from, from + READS_AT_ONCE).map(one))));
    }
    const more = looked.length < all.length;
    return {
      // An emptied space stays, since deleting it would let a late write land in the next one of its name.
      found: looked.filter(({ empty, entry }) => entry.deleting || !empty).map(({ entry }) => entry),
      more,
      next: more && looked.length > first.length ? looked.at(-1)?.entry.key : undefined,
    };
  };

  return {
    store,

    /**
     * Ends the plugin's writes that are still on their way, once it may no longer write: each names a fence from before.
     * Throws when the member's data server cannot be told.
     */
    endWrites: async (member: Did, plugin: PluginId): Promise<void> => {
      const key = spaceKeyOf(plugin);
      // A plugin no key can name has no space, and so nothing under way.
      const held = key === null ? null : await spaces.readKeys(member, key, 1);
      // `superseded` serves as well: then another write passed the fence that was read here. Without a fence there is
      // nothing to end: every write names one that is gone.
      if (key !== null && held !== null && held.fence !== null) await spaces.change(member, key, held.fence, []);
    },

    /**
     * What plugins stored for the member, installed or not. `more`: there are more spaces, or more in them, than are read
     * for one export or in the time it has, so this is not all of it. Throws when a space could not be read.
     */
    kept: async (member: Did): Promise<{ readonly kept: readonly KeptValues[]; readonly more: boolean }> => {
      const until = performance.now() + EXPORT_MS;
      let bytes = 0;
      const { found, more } = await eachSpace(
        member,
        async (key) => {
          const read = await spaces.read(member, key);
          const named = [...(read?.values ?? [])];
          const there = named.filter(([, value]) => value !== undefined);
          const values = Object.fromEntries(there);
          bytes += Buffer.byteLength(JSON.stringify(values));
          const whole = read?.whole !== false && there.length === named.length;
          return { values, ...(whole ? {} : { whole }), fence: read?.fence, empty: whole && named.length === 0 };
        },
        { most: MAX_EXPORTED_SPACES, full: () => bytes > MAX_KEPT_BYTES || performance.now() >= until },
      );
      return { kept: found, more };
    },

    /**
     * As `kept`, without the values, so one with more in it than can be read is listed and can be deleted. In parts: with
     * `next` there are more spaces, which are asked for `after` it, and a part may have nothing in it.
     */
    listed: async (
      member: Did,
      after?: string,
    ): Promise<{ readonly listed: readonly ListedValues[]; readonly next: string | undefined }> => {
      const { found, next } = await eachSpace(
        member,
        async (key) => {
          const read = await spaces.readKeys(member, key, 1);
          return { fence: read?.fence, empty: read === null || read.keys.size === 0 };
        },
        { after },
      );
      return { listed: found, next };
    },

    /** Whether this author's plugin has values of the member's, or a deletion of them is unfinished. */
    state: async (member: Did, plugin: PluginId): Promise<"none" | "kept" | "deleting"> => {
      const key = keyFor(plugin);
      if (await isDeleting(member, key)) return "deleting";
      const held = await spaces.readKeys(member, key, 1);
      if (held?.fence === null) return "deleting";
      return (held?.keys.size ?? 0) > 0 ? "kept" : "none";
    },

    /**
     * Deletes everything under one space key; `not_found` when the member has no such space and no deletion of it on
     * record. It is on record before the first delete and until nothing is left, and no plugin writes there meanwhile, so
     * one that stopped half way is finished by asking again, also when an erasure or another app took the rest since.
     * Throws then, and once `goOn` says no, asked before it begins and before each batch.
     *
     * A later deletion of the same may overtake it, finish, and let the plugin store something new. So whatever it reads,
     * it acts on only while its own is still the one on record. When the later one has ended, all this one was asked to
     * delete is gone: `deleted`. While that is still on record this throws, as nothing says yet that all is.
     */
    delete: async (
      who: AccountUser,
      key: string,
      goOn: () => Promise<boolean> = within(DELETION_MS),
    ): Promise<"deleted" | "not_found"> => {
      const member = who.did;
      if ((await spaces.readKeys(member, key, 1)) === null && !(await isDeleting(member, key))) return "not_found";
      if (!(await goOn())) throw new Error("plugin space: no longer to be deleted");
      const begun = await deletions.begin(who, key);
      let passed = false;
      for (let attempt = 0; attempt < DELETION_TRIES; attempt += 1) {
        const held = await spaces.readKeys(member, key, DELETES_PER_BATCH);
        if (!(await goOn())) throw new Error("plugin space: not deleted in time");
        // Asked after the read. A later deletion passes the fence after it is on record and before it ends, so when this
        // one still stood, the fence read above refuses every change once anything new can be stored.
        const stands = await deletions.stands(who, key, begun);
        if (stands === "ended") return "deleted";
        if (stands === "newer") throw new Error("plugin space: a later deletion goes on with it");
        // Emptied by something else. A new fence, passed as any other, shows that the data server takes writes and has
        // nothing left, and refuses a first value that is still on its way.
        if (held === null) {
          await spaces.open(member, key);
          continue;
        }
        if (held.fence === null) {
          await spaces.refence(member, key);
          continue;
        }
        if (passed && held.keys.size === 0) {
          await deletions.end(member, key, begun);
          return "deleted";
        }
        // Passed even when nothing is there: a write under way may have read the fence before the deletion began.
        const changes = [...held.keys].map((rkey) => ({ op: "delete", rkey }) as const);
        passed = (await spaces.change(member, key, held.fence, changes)) === "made" || passed;
      }
      throw new Error("plugin space: values are still being written");
    },
  };
}
export type SpaceValues = ReturnType<typeof createSpaceValues>;
