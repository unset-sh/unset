// The known-abuse check every new picture passes last, after the image worker re-encoded it and before it is kept
// (upload.ts): its PDQ hashes are matched against a list unset holds, so no picture, private or public, leaves unset for
// it. A match is never kept or published, the member sees the same refusal as any other, unset's moderators are
// flagged, and an evidence package is sealed to a key the server cannot open (evidence.ts). See docs/domains.md.
import type { Did } from "../../shared/identity/index.ts";

/** The converted file the screen is shown: the very bytes a draft would keep. */
export type ScreenedImage = { readonly webp: Uint8Array; readonly width: number; readonly height: number };

/**
 * A PDQ hash as the image worker answers it: 64 hex characters and its quality, 0 to 100. A picture has one of its
 * stored colours and, with transparency, one each as it shows on white, on black and on middle grey.
 */
export type Pdq = { readonly hash: string; readonly quality: number };

/** PDQ's usual match threshold: hashes at most this many bits apart are the same picture. */
export const MATCH_DISTANCE = 31;
/** Below this quality a hash says too little about its picture to match on (PDQ's own guidance). */
export const MIN_QUALITY = 50;

const HASH = /^[0-9a-f]{64}$/;
const LIST_NAME = /^[a-z0-9][a-z0-9_.-]{0,62}$/;

export type HeldMatch = { readonly list: string; readonly hash: string; readonly distance: number };

/** The hash lists unset holds, matched in memory. */
export type HeldList = { readonly size: number; match(pdq: Pdq): HeldMatch | undefined };

const words = (hash: string) =>
  Uint32Array.from({ length: 8 }, (_, i) => Number.parseInt(hash.slice(i * 8, i * 8 + 8), 16));

function bitCount(value: number): number {
  let x = value - ((value >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) & 0xff;
}

/**
 * A list file's entries: one hash per line, optionally followed by the list it came from; `#` starts a comment line.
 * Any other line refuses the whole file, so a damaged list never loads as a shorter one.
 */
export function parseHeldList(text: string, fallbackList = "held"): HeldList {
  const entries: { list: string; hash: string; words: Uint32Array }[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const [hash = "", list = fallbackList, ...rest] = line.split(/\s+/);
    if (!HASH.test(hash) || !LIST_NAME.test(list) || rest.length > 0) {
      throw new Error(`picture hash list: line ${index + 1} is not a PDQ hash and list name`);
    }
    entries.push({ list, hash, words: words(hash) });
  }
  return {
    size: entries.length,
    match(pdq) {
      if (!HASH.test(pdq.hash) || pdq.quality < MIN_QUALITY) return undefined;
      const probe = words(pdq.hash);
      let best: HeldMatch | undefined;
      for (const entry of entries) {
        let distance = 0;
        for (let i = 0; i < 8 && distance <= MATCH_DISTANCE; i++) {
          distance += bitCount(((probe[i] ?? 0) ^ (entry.words[i] ?? 0)) >>> 0);
        }
        if (distance <= MATCH_DISTANCE && (best === undefined || distance < best.distance)) {
          best = { list: entry.list, hash: entry.hash, distance };
        }
      }
      return best;
    },
  };
}

/** The nearest match of any of a picture's hashes, with the hash that made it. */
export function nearestMatch(list: HeldList, pdqs: readonly Pdq[]) {
  return pdqs
    .flatMap((pdq) => {
      const match = list.match(pdq);
      return match === undefined ? [] : [{ pdq, match }];
    })
    .sort((a, b) => a.match.distance - b.match.distance)[0];
}

/** What unset already holds about the upload as it arrives: nothing is collected for a match that is not here. */
export type UploadContext = {
  readonly at: Date;
  /** The member's address as web saw it, when web passed it on. */
  readonly address?: string | undefined;
  /** The browser and system name (utils/device-label.ts), never the full user agent. */
  readonly device?: string | undefined;
};

export type MatchedUpload = {
  readonly did: Did;
  readonly image: ScreenedImage;
  /** The hash that matched. */
  readonly pdq: Pdq;
  readonly match: HeldMatch;
  readonly context: UploadContext;
};

/** Seals and keeps a match's evidence package, and answers its id; throws when it could not be kept. */
export type EvidenceKeeper = (upload: MatchedUpload) => Promise<string>;
/** Puts a match in front of unset's moderators. */
export type MatchFlag = (did: Did) => Promise<unknown>;

/** The last check before a picture is kept: `refused` for a match, which the member sees as any other refusal. */
export type PictureScreen = (upload: {
  readonly did: Did;
  readonly image: ScreenedImage;
  readonly pdqs: readonly Pdq[];
  readonly context: UploadContext;
}) => Promise<"clear" | "refused">;

export type ScreenEvents = { matched(kept: boolean, flagged: boolean): void };

export function createPictureScreen(deps: {
  readonly list: HeldList;
  readonly keep: EvidenceKeeper;
  readonly flag: MatchFlag | undefined;
  /**
   * Told of a package whose match the moderators have, so that nobody reports it again. When that fails, or the process
   * ends before it, the match is reported twice, which is better than never.
   */
  readonly reported?: (id: string) => Promise<unknown>;
  readonly events?: ScreenEvents;
}): PictureScreen {
  return async ({ pdqs, ...upload }) => {
    const nearest = nearestMatch(deps.list, pdqs);
    if (nearest === undefined) return "clear";
    const [kept, flagged] = await Promise.all([
      // Told below, as lost evidence.
      // ast-grep-ignore: no-silent-catch
      deps.keep({ ...upload, ...nearest }).catch(() => undefined),
      deps.flag === undefined
        ? Promise.resolve(false)
        : deps.flag(upload.did).then(
            (answer) => answer === "filed",
            () => false,
          ),
    ]);
    if (kept !== undefined && flagged) await deps.reported?.(kept);
    deps.events?.matched(kept !== undefined, flagged);
    return "refused";
  };
}
