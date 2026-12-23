// Test support: installations and stored values kept in memory, as the real stores answer them.
import type { HeldInstallation, InstallationState, PluginData, PluginSwitch } from "./broker.ts";

/** A record as the store reads it. What was saved stands for its version here, so another object is another version. */
const versions = new WeakMap<InstallationState, string>();
export function heldAs(state: InstallationState | null | undefined): HeldInstallation | null {
  if (state === null || state === undefined) return null;
  const version = versions.get(state) ?? crypto.randomUUID();
  versions.set(state, version);
  return { ...state, version };
}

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
