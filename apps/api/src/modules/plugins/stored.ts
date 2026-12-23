// What plugins stored for a member, for their data export and the end of their account. Neither asks whether plugins can
// run: values outlive the runner being switched off, a package leaving the catalogue, and an outage. What cannot be
// reached is an error, never "nothing".
import type { Did } from "../../shared/identity/index.ts";
import type { HeldPlugin, InstallationStore, PluginCatalog, PluginData, Serialize } from "./broker.ts";
import { serialized } from "./broker.ts";

export type StoredPorts = {
  readonly store: Pick<InstallationStore, "list">;
  /** Undefined without a package store. */
  readonly catalog: PluginCatalog | undefined;
  /** Undefined when this API holds no key to the values. */
  readonly data: PluginData | undefined;
  /** The same turns the runs take, so an answer never falls between a run's read and its write. */
  readonly serialize: Serialize;
};

export function createStoredValues(ports: StoredPorts) {
  const data = ports.data === undefined ? undefined : serialized(ports.data, ports.serialize);
  // A plugin stores values only while it is installed, and a removal deletes them before the installation. So each
  // installation may have values, and a member with none has none. The offered ones are asked too, for the empty object
  // a removal can leave (libs/plugin-data).
  const named = async (did: Did) => {
    const [offered, mine] = await Promise.all([ports.catalog?.list() ?? [], ports.store.list(did)]);
    if (data === undefined && mine.size > 0) throw new Error("plugin data: no key to values that may be stored");
    return {
      mine,
      names: [...new Set([...mine.keys(), ...offered.map((e) => e.manifest.name)])].toSorted(),
    };
  };
  return {
    /**
     * Every plugin the member installed, with what it may do and what it stored for them. Throws when any of it cannot be
     * read.
     */
    async held(did: Did): Promise<readonly HeldPlugin[]> {
      const { mine, names } = await named(did);
      if (data === undefined) return [];
      const held = await Promise.all(
        names.map(async (name): Promise<HeldPlugin | null> => {
          const values = await data.all(did, name);
          const installed = mine.get(name) ?? null;
          return installed === null && Object.keys(values).length === 0 ? null : { name, installed, values };
        }),
      );
      return held.filter((plugin) => plugin !== null);
    },

    /**
     * Deletes what every plugin stored for the member. Throws while any of it may be left, so it goes before the
     * installations, which name it; repeating is harmless. `still` says whether what is stored now is the erased
     * account's; once it is not, this deletes nothing more and throws. `had`: plugins they had installed, for when the
     * installations are gone and the catalogue may not list each of them.
     */
    async forget(did: Did, still: () => Promise<boolean>, had: readonly string[] = []): Promise<void> {
      const { names } = await named(did);
      if (data === undefined && had.length > 0) throw new Error("plugin data: no key to values that may be stored");
      if (data !== undefined)
        await Promise.all([...new Set([...names, ...had])].map((name) => data.clear(did, name, still)));
    },
  };
}

export type StoredValues = ReturnType<typeof createStoredValues>;
