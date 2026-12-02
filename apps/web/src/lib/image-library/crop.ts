// A crop window on a library image (sh.unset.embed.defs#crop): parts of 10000 of the stored file's width and height,
// whose pixel proportion must be its aspect exactly, or readers show the whole picture (apps/api domains/image/image.ts
// acceptedCrop, which `acceptedCrop` here repeats so the page draws what the API keeps).
import type { Crop } from "#lib/card-board/cards.ts";

export type Aspect = Crop["aspect"];
/** The stored file's pixel size. */
export type Pixels = { readonly width: number; readonly height: number };

const BASIS = 10000;
/** Width to height of each aspect, in the order the editor offers them. */
export const ASPECTS: Readonly<Record<Aspect, readonly [number, number]>> = {
  "1:1": [1, 1],
  "2:1": [2, 1],
  "1:2": [1, 2],
};

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const isCount = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/** The window when it fits and its pixel proportion is exactly its aspect, else undefined (the whole picture). */
export function acceptedCrop(pixels: Pixels, crop: Crop): Crop | undefined {
  if (!isCount(pixels.width, 1, Number.MAX_SAFE_INTEGER) || !isCount(pixels.height, 1, Number.MAX_SAFE_INTEGER)) {
    return undefined;
  }
  const { x, y, width, height } = crop;
  if (!isCount(x, 0, BASIS - 1) || !isCount(y, 0, BASIS - 1)) return undefined;
  if (!isCount(width, 1, BASIS - x) || !isCount(height, 1, BASIS - y)) return undefined;
  const ratio = ASPECTS[crop.aspect];
  if (ratio === undefined) return undefined;
  const [across, down] = ratio;
  const shown = BigInt(down) * BigInt(width) * BigInt(pixels.width);
  return shown === BigInt(across) * BigInt(height) * BigInt(pixels.height) ? crop : undefined;
}

/**
 * The largest exact window of `aspect` on `pixels`, centred as near (cx, cy) as it fits, in parts of 10000; undefined
 * when no window of that aspect is exact (a stored file is at most 2560 px a side, which always has one).
 */
export function cropAt(aspect: Aspect, pixels: Pixels, cx = BASIS / 2, cy = BASIS / 2): Crop | undefined {
  const [across, down] = ASPECTS[aspect];
  // down * width * Pw == across * height * Ph holds for width = k * A / g, height = k * B / g.
  const a = across * pixels.height;
  const b = down * pixels.width;
  const g = gcd(a, b);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || g === 0) return undefined;
  const k = Math.floor(BASIS / Math.max(a / g, b / g));
  if (k < 1) return undefined;
  const width = (k * a) / g;
  const height = (k * b) / g;
  const place = (centre: number, size: number) => Math.min(Math.max(Math.round(centre - size / 2), 0), BASIS - size);
  return { aspect, x: place(cx, width), y: place(cy, height), width, height };
}

/** The widest side worth sending: the image worker fits every picture inside 2560 px (apps/image-worker). */
const MAX_SIDE = 2560;

/**
 * A new PNG of just `crop`'s window of `file`, turned upright and fitted inside 2560 px, for a use that stores the
 * cut picture itself (the avatar, a blob with no crop field). The canvas writes no metadata.
 */
export async function cropFile(file: Blob, crop: Crop): Promise<File> {
  const whole = await createImageBitmap(file);
  const { width, height } = whole;
  const sx = Math.round((crop.x * width) / BASIS);
  const sy = Math.round((crop.y * height) / BASIS);
  const sw = Math.max(1, Math.round((crop.width * width) / BASIS));
  const sh = Math.max(1, Math.round((crop.height * height) / BASIS));
  const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(sw * scale)), Math.max(1, Math.round(sh * scale)));
  canvas.getContext("2d")?.drawImage(whole, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  whole.close();
  return new File([await canvas.convertToBlob({ type: "image/png" })], "picture.png", { type: "image/png" });
}
