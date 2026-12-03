// The rule a crop window (sh.unset.embed.defs#crop) keeps that the lexicon cannot say: it fits the image, and its
// pixel proportion is its aspect to within a pixel. API and web both read it from here; it imports nothing generated,
// so web takes it without the validators (package.json "./crop"). index.test.ts checks the aspects against the schema.

/** Parts of the image width or height that make the whole of it. */
export const BASIS = 10000;

/** Width to height of each aspect the lexicon names, in the order an editor offers them. */
export const ASPECTS = {
  "1:1": [1, 1],
  "2:1": [2, 1],
  "1:2": [1, 2],
} as const satisfies Record<string, readonly [number, number]>;

export type Aspect = keyof typeof ASPECTS;
/** A crop window: the five lexicon fields. */
export type Crop = {
  readonly aspect: Aspect;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};
/** The stored file's pixel size, from the image record's aspectRatio. */
export type Pixels = { readonly width: number; readonly height: number };

const isCount = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

export function isAspect(value: string): value is Aspect {
  return Object.hasOwn(ASPECTS, value);
}

/**
 * The window when it fits inside the image and its pixel proportion is its aspect to within one pixel per aspect
 * unit (`|down·w − across·h| ≤ across + down` in stored pixels); undefined when it does not, which readers show as the
 * full frame. The tolerance lets a window of any size be exact enough: parts of 10000 cannot always hit a proportion
 * exactly, and a re-encoded file a pixel off still keeps its crops. Compared as bigints, so nothing rounds.
 */
export function acceptedCrop<C extends Crop>(pixels: Pixels, crop: C): C | undefined {
  if (!isCount(pixels.width, 1, Number.MAX_SAFE_INTEGER) || !isCount(pixels.height, 1, Number.MAX_SAFE_INTEGER)) {
    return undefined;
  }
  const { x, y, width, height } = crop;
  if (!isCount(x, 0, BASIS - 1) || !isCount(y, 0, BASIS - 1)) return undefined;
  if (!isCount(width, 1, BASIS - x) || !isCount(height, 1, BASIS - y)) return undefined;
  if (!isAspect(crop.aspect)) return undefined;
  const [across, down] = ASPECTS[crop.aspect].map(BigInt) as [bigint, bigint];
  // In stored pixels times BASIS: down · (width·W) against across · (height·H).
  const shown = down * BigInt(width) * BigInt(pixels.width);
  const wanted = across * BigInt(height) * BigInt(pixels.height);
  const off = shown > wanted ? shown - wanted : wanted - shown;
  return off <= (across + down) * BigInt(BASIS) ? crop : undefined;
}
