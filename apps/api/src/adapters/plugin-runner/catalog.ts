// The plugins Core offers: images pinned by digest (config PLUGIN_IMAGES), each with the manifest read from the image
// itself, so the manifest and the code it describes are one artifact. An image is immutable, so each manifest is read
// once; one that cannot be read yet is tried again on the next listing, and one that is refused stays out.
import {
  type CatalogEntry,
  type PluginCatalog,
  type PluginRunner,
  parseManifest,
} from "../../domains/plugins/index.ts";
import type { Logger } from "../../shared/log/index.ts";

export function createPluginCatalog(runner: PluginRunner, images: readonly string[], log: Logger): PluginCatalog {
  const read = new Map<string, CatalogEntry | "refused">();
  return {
    async list() {
      for (const image of images) {
        if (read.has(image)) continue;
        const text = await runner.file(image, "manifest.json");
        if (text === null) continue;
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          raw = null;
        }
        const manifest = parseManifest(raw);
        if ("refused" in manifest) {
          log.warn("plugin.manifest_refused", { reason: manifest.refused });
          read.set(image, "refused");
        } else {
          read.set(image, { image, manifest });
        }
      }
      const entries = images.map((image) => read.get(image)).filter((e): e is CatalogEntry => typeof e === "object");
      // One plugin per name: the first image listed.
      return entries.filter((e, i) => entries.findIndex((f) => f.manifest.name === e.manifest.name) === i);
    },
  };
}
