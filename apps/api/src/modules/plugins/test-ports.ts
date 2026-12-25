// Test support: installations and stored values kept in memory, as the real stores answer them.
import type { PluginDeletions, PluginSpaces } from "./space-values.ts";
import type { AccountUser, Did } from "../../shared/identity/index.ts";
import type {
  HeldInstallation,
  InstallationState,
  InstallationStore,
  PluginData,
  Plugins,
  PluginSwitch,
} from "./broker.ts";

/** A record as the store reads it. What was saved stands for its version here, so another object is another version. */
const versions = new WeakMap<InstallationState, string>();
export function heldAs(state: InstallationState | null | undefined): HeldInstallation | null {
  if (state === null || state === undefined) return null;
  const version = versions.get(state) ?? crypto.randomUUID();
  versions.set(state, version);
  return { ...state, version };
}

/** Records as the store lists them. */
export const heldMap = (records: Iterable<readonly [string, InstallationState]>): Map<string, HeldInstallation> =>
  new Map([...records].map(([name, state]) => [name, heldAs(state) as HeldInstallation]));

/** What a store in memory answers a save with: the version `heldAs` reads it as. */
export const versionOfSaved = (state: InstallationState): string | null => heldAs(state)?.version ?? null;

/** Values by `keyOf(member, plugin)`; each write makes a new version and refuses one that is no longer stored. */
export function memoryData(
  values: Map<string, Readonly<Record<string, object>>>,
  keyOf: (member: string, plugin: string) => string = (member, plugin) => `${member}/${plugin}`,
): PluginData {
  const marks = new Map<string, string>();
  const versionOf = (key: string) => (values.has(key) ? (marks.get(key) ?? "first") : null);
  return {
    read: (member, plugin) => {
      const key = keyOf(member, plugin);
      return Promise.resolve({ values: values.get(key) ?? {}, version: versionOf(key) });
    },
    create: (member, plugin) => {
      const key = keyOf(member, plugin);
      if (values.has(key)) return Promise.reject(new Error("something is stored"));
      values.set(key, {});
      const version = crypto.randomUUID();
      marks.set(key, version);
      return Promise.resolve(version);
    },
    write: (member, plugin, next, version) => {
      const key = keyOf(member, plugin);
      if (versionOf(key) !== version) return Promise.reject(new Error("another copy is stored"));
      values.set(key, { ...next });
      marks.set(key, crypto.randomUUID());
      return Promise.resolve();
    },
    version: (member, plugin) => Promise.resolve(versionOf(keyOf(member, plugin))),
    remove: (member, plugin, version) => {
      const key = keyOf(member, plugin);
      if (versionOf(key) !== version) return Promise.resolve(false);
      marks.delete(key);
      return Promise.resolve(values.delete(key));
    },
  };
}

/** No plugin was ever switched off. */
export const neverOff: PluginSwitch = { read: () => Promise.resolve({ off: false, change: 0 }) };

/** Members' plugin spaces, where one of the changes built on one read is made, as the fence has it. */
export function memorySpaces() {
  /** `fence` is null in a space an erasure left before it deleted the values. */
  const held = new Map<string, { fence: number | null; values: Map<string, unknown> }>();
  const at = (member: string, key: string) => `${member}/${key}`;
  const copyOf = (space: { fence: number | null; values: Map<string, unknown> } | undefined) =>
    space === undefined || (space.fence === null && space.values.size === 0)
      ? null
      : { fence: space.fence, values: new Map(space.values) };
  let made = 0;
  /** Never one that was there before, as a real fence's key is not: no write under way names it. */
  const newFence = () => (made += 1_000_000);
  const state = { away: false };
  const answer = async <T>(work: () => T): Promise<T> => {
    await Promise.resolve();
    if (state.away) throw new Error("the data server is away");
    return work();
  };
  const spaces: PluginSpaces<number> = {
    keys: (member) =>
      answer(() => [...held.keys()].filter((k) => k.startsWith(at(member, ""))).map((k) => k.slice(member.length + 1))),
    read: (member, key) => answer(() => copyOf(held.get(at(member, key)))),
    readKeys: (member, key, most) =>
      answer(() => {
        const space = copyOf(held.get(at(member, key)));
        return space && { fence: space.fence, keys: new Set([...space.values.keys()].slice(0, most)) };
      }),
    readOne: (member, key, rkey) =>
      answer(() => {
        const space = copyOf(held.get(at(member, key)));
        return space && { fence: space.fence, value: space.values.get(rkey) };
      }),
    open: (member, key) =>
      answer(() => {
        const there = held.get(at(member, key));
        if (there?.fence === null && there.values.size > 0) throw new Error("not all deleted");
        const { fence, values } = there ?? { fence: null, values: new Map<string, unknown>() };
        const space = { fence: fence ?? newFence(), values };
        held.set(at(member, key), space);
        return { fence: space.fence, values: new Map(space.values) };
      }),
    change: (member, key, fence, changes) =>
      answer(() => {
        const space = held.get(at(member, key));
        if (space === undefined) throw new Error("no such space");
        if (space.fence !== fence) return "superseded";
        space.fence = fence + 1;
        for (const change of changes)
          if (change.op === "delete") space.values.delete(change.rkey);
          else space.values.set(change.rkey, change.value);
        return "made";
      }),
    refence: (member, key) =>
      answer(() => {
        const space = held.get(at(member, key));
        if (space?.fence === null) space.fence = newFence();
      }),
  };
  return { spaces, held, state };
}

/** Which deletions are unfinished, kept in memory. */
export function memoryDeletions() {
  /** Which deletion is on record, by its member and space. */
  const marked = new Map<string, string>();
  const deletions: PluginDeletions = {
    begin: ({ did }, key) => {
      const begun = crypto.randomUUID();
      marked.set(`${did}/${key}`, begun);
      return Promise.resolve(begun);
    },
    stands: ({ did }, key, begun) => {
      const now = marked.get(`${did}/${key}`);
      return Promise.resolve(now === undefined ? "ended" : now === begun ? "own" : "newer");
    },
    end: (member, key, begun) => {
      if (marked.get(`${member}/${key}`) === begun) marked.delete(`${member}/${key}`);
      return Promise.resolve();
    },
    keys: (member) =>
      Promise.resolve(
        new Set([...marked.keys()].filter((k) => k.startsWith(`${member}/`)).map((k) => k.slice(member.length + 1))),
      ),
  };
  return { deletions, marked };
}

/** Runs a plugin as its page does right after it was opened: with the name the list gave it. */
export async function runOpened(
  plugins: Pick<Plugins, "list" | "invoke">,
  did: Did,
  name: string,
  input: unknown,
): ReturnType<Plugins["invoke"]> {
  const { offered } = await plugins.list(did);
  return plugins.invoke(did, name, input, offered.find(({ manifest }) => manifest.name === name)?.opened ?? "none");
}

/** Writes an installation whatever stood before, as a test sets one up. The API's own writes name what they were decided on. */
export async function putInstallation(
  store: Pick<InstallationStore, "get" | "save">,
  who: AccountUser,
  plugin: string,
  state: InstallationState,
): Promise<void> {
  const since = (await store.get(who.did, plugin))?.version ?? null;
  if ((await store.save(who, plugin, state, since)) === null) throw new Error("the installation changed meanwhile");
}
