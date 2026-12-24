// Avatars in a format unset does not serve, converted once and kept in memory for the next readers. Only the
// conversion is kept: every read still asks for the profile, the file and the picture check, so a removed or
// blocked avatar is gone at once. Files not kept yet are converted one at a time, and each account has one in line:
// the one that used the worker least lately goes first, new accounts together counting as one (./worker-line.ts).
import { createHash } from "node:crypto";
import { createOneEach } from "../../shared/http/places.ts";
import type { AvatarConverter, ImageConverter } from "../../modules/image/upload.ts";
import { createWorkerLine } from "./worker-line.ts";

/** About 100 converted avatars of ordinary size, and at least 20 of the largest (LARGEST_PICTURE_BYTES). */
const KEPT_BYTES = 32 * 1024 * 1024;
/** Counted for each entry besides its file, so refusals cannot pile up. */
const ENTRY_BYTES = 1024;
/** Files under way at once, the one converting included: at 2 MB each, at most 32 MB. */
const WAITING = 16;
/** How long a file waits for its turn before its reader sees the generated avatar instead. */
const WAIT_MS = 5_000;
/** How long a file is left alone after the worker failed on it, which it may do again after as much work. */
const FAILED_MS = 60_000;
/** How long the worker's refusal of a file stands: a new release of the worker, or another try, may read it. */
const REFUSED_MS = 60 * 60 * 1000;

/** Says of each source whether it is an account with a history here; never rejects. See ./worker-line.ts. */
type Settled = (source: string) => Promise<boolean>;
const NOBODY: Settled = () => Promise.resolve(false);

type Converted = Awaited<ReturnType<ImageConverter>>;

const sizeOf = (result: Converted) => ENTRY_BYTES + (result.ok ? result.image.webp.byteLength : 0);

/**
 * `convert`, answering the same file (by SHA-256, as its CID names it) from memory, the least recently read going
 * first past `most` bytes. Equal files asked for at once share one conversion. `busy` is not kept: the worker had no
 * place, or `waiting` files of accounts that used it no more were under way, or the file waited `waitMs`, or its source has
 * another in line.
 */
export function keepConversions(
  convert: ImageConverter,
  { most = KEPT_BYTES, waiting = WAITING, waitMs = WAIT_MS, now = () => performance.now(), settled = NOBODY } = {},
): AvatarConverter {
  const kept = new Map<string, { readonly result: Converted; readonly until: number }>();
  const [inLine, oneEach] = [createWorkerLine(waiting, waitMs, now), createOneEach()];
  const running = new Map<string, Promise<Converted>>();
  let held = 0;

  function drop(key: string) {
    const entry = kept.get(key);
    if (entry === undefined) return;
    kept.delete(key);
    held -= sizeOf(entry.result);
  }

  function keep(key: string, result: Converted) {
    const lasts = result.ok ? Infinity : result.code === "unavailable" ? FAILED_MS : REFUSED_MS;
    kept.set(key, { result, until: now() + lasts });
    held += sizeOf(result);
    for (const oldest of kept.keys()) {
      if (held <= most) return;
      drop(oldest);
    }
  }

  async function run(key: string, bytes: Uint8Array, source: string): Promise<Converted> {
    const taken = await oneEach(source, async () =>
      inLine({ source, settled: await settled(source) }, () => convert(bytes)),
    );
    const result = taken.ok ? taken.value : ({ ok: false, code: "busy" } as const);
    if (result.ok || result.code !== "busy") keep(key, result);
    return result;
  }

  return (bytes, source) => {
    const key = createHash("sha256").update(bytes).digest("base64");
    const known = kept.get(key);
    if (known !== undefined && now() < known.until) {
      // A Map lists its keys as they were added, so the one just read goes to the end.
      kept.delete(key);
      kept.set(key, known);
      return Promise.resolve(known.result);
    }
    drop(key);
    let work = running.get(key);
    if (work === undefined) {
      work = run(key, bytes, source).finally(() => running.delete(key));
      running.set(key, work);
    }
    return work;
  };
}
