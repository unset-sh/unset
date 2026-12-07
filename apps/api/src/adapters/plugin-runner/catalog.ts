// The plugins Core offers: images pinned by digest (config PLUGIN_IMAGES), each with the manifest read from the image
// itself, so the manifest and the code it describes are one artifact. An image is immutable, so each manifest is read
// once; one that cannot be read yet is tried again after RETRY_MS, and one that is refused stays out.
import {
  type CatalogEntry,
  type PluginCatalog,
  type PluginRunner,
  parseManifest,
} from "../../domains/plugins/index.ts";
import type { Logger } from "../../shared/log/index.ts";

/** How long an image whose manifest could not be read is left before it is tried again. */
const RETRY_MS = 30_000;

export function createPluginCatalog(runner: PluginRunner, images: readonly string[], log: Logger): PluginCatalog {
  const read = new Map<string, CatalogEntry | "refused">();
  // One read per image at a time, shared by every listing that waits for it.
  const reading = new Map<string, Promise<void>>();
  const retryAt = new Map<string, number>();
  const load = async (image: string) => {
    const text = await runner.file(image, "manifest.json");
    if (text === null) return void retryAt.set(image, Date.now() + RETRY_MS);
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
  };
  return {
    async list() {
      const due = images.filter((image) => !read.has(image) && (retryAt.get(image) ?? 0) <= Date.now());
      await Promise.all(
        due.map((image) => {
          let pending = reading.get(image);
          if (pending === undefined) {
            pending = load(image).finally(() => reading.delete(image));
            reading.set(image, pending);
          }
          return pending;
        }),
      );
      const entries = images.map((image) => read.get(image)).filter((e): e is CatalogEntry => typeof e === "object");
      // One plugin per name: the first image listed.
      return entries.filter((e, i) => entries.findIndex((f) => f.manifest.name === e.manifest.name) === i);
    },
  };
}
