// The plugins Core offers: packages named by the hash of their index (config PLUGIN_PACKAGES), each with the manifest
// read from the package itself, so the manifest and the code it describes are one artifact. A package is immutable,
// so each is read once; one that cannot be read yet is tried again after RETRY_MS, and one that is refused stays out.
import { parseManifest } from "@unset-sh/plugin-contract";
import {
  type CatalogEntry,
  isServed,
  type PackageStore,
  type PluginCatalog,
  parsePackageIndex,
} from "../../domains/plugins/index.ts";
import type { Logger } from "../../shared/log/index.ts";

/** How long a package that could not be read is left before it is tried again. */
const RETRY_MS = 30_000;

type Read = CatalogEntry | { readonly refused: string } | null;

const read = async (store: PackageStore, id: string): Promise<Read> => {
  const index = await store.file(id);
  if (index === null) return null;
  const files = parsePackageIndex(index);
  if (files === null) return { refused: "index" };
  const manifestHash = files.get("manifest.json");
  if (manifestHash === undefined) return { refused: "manifest missing" };
  const text = await store.file(manifestHash);
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const manifest = parseManifest(raw);
  if ("refused" in manifest) return manifest;
  if (!manifest.operations.every(isServed)) return { refused: "operations" };
  const backend = files.get(manifest.backend);
  const ui = files.get(manifest.ui);
  if (backend === undefined || ui === undefined) return { refused: "files missing" };
  return { package: id, manifest, backend, ui };
};

export function createPluginCatalog(store: PackageStore, packages: readonly string[], log: Logger): PluginCatalog {
  const known = new Map<string, CatalogEntry | "refused">();
  // One read per package at a time, shared by every listing that waits for it.
  const reading = new Map<string, Promise<void>>();
  const retryAt = new Map<string, number>();
  const load = async (id: string) => {
    const found = await read(store, id);
    if (found === null) return void retryAt.set(id, Date.now() + RETRY_MS);
    if ("refused" in found) {
      log.warn("plugin.package_refused", { reason: found.refused });
      known.set(id, "refused");
    } else {
      known.set(id, found);
    }
  };
  return {
    async list() {
      const due = packages.filter((id) => !known.has(id) && (retryAt.get(id) ?? 0) <= Date.now());
      await Promise.all(
        due.map((id) => {
          let pending = reading.get(id);
          if (pending === undefined) {
            pending = load(id).finally(() => reading.delete(id));
            reading.set(id, pending);
          }
          return pending;
        }),
      );
      const entries = packages.map((id) => known.get(id)).filter((e): e is CatalogEntry => typeof e === "object");
      // One plugin per name: the first package listed.
      return entries.filter((e, i) => entries.findIndex((f) => f.manifest.name === e.manifest.name) === i);
    },
  };
}
