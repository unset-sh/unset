// Avatars in a format unset does not serve, converted once and kept in memory for the next readers. Only the
// conversion is kept: every read still asks for the profile, the file and the picture check, so a removed or
// blocked avatar is gone at once.
import { createHash } from "node:crypto";
import type { ImageConverter } from "../../modules/image/upload.ts";

/** About 100 converted avatars of ordinary size, and at least 20 of the largest (MAX_WEBP_BYTES). */
const KEPT_BYTES = 32 * 1024 * 1024;
/** Counted for each entry besides its file, so refusals cannot pile up. */
const ENTRY_BYTES = 1024;

type Converted = Awaited<ReturnType<ImageConverter>>;

const sizeOf = (result: Converted) => ENTRY_BYTES + (result.ok ? result.image.webp.byteLength : 0);

/**
 * `convert`, answering the same file (by SHA-256, as its CID names it) from memory, the least recently read going
 * first past `most` bytes. Equal files asked for at once share one conversion. A busy or silent worker is not kept.
 */
export function keepConversions(convert: ImageConverter, most = KEPT_BYTES): ImageConverter {
  const kept = new Map<string, Converted>();
  const running = new Map<string, Promise<Converted>>();
  let held = 0;

  function keep(key: string, result: Converted) {
    kept.set(key, result);
    held += sizeOf(result);
    for (const [oldest, entry] of kept) {
      if (held <= most) return;
      kept.delete(oldest);
      held -= sizeOf(entry);
    }
  }

  async function run(key: string, bytes: Uint8Array): Promise<Converted> {
    const result = await convert(bytes);
    if (result.ok || (result.code !== "busy" && result.code !== "unavailable")) keep(key, result);
    return result;
  }

  return (bytes) => {
    const key = createHash("sha256").update(bytes).digest("base64");
    const known = kept.get(key);
    if (known !== undefined) {
      // A Map lists its keys as they were added, so the one just read goes to the end.
      kept.delete(key);
      kept.set(key, known);
      return Promise.resolve(known);
    }
    let work = running.get(key);
    if (work === undefined) {
      work = run(key, bytes).finally(() => running.delete(key));
      running.set(key, work);
    }
    return work;
  };
}
