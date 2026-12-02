// A crop window on a library image (sh.unset.embed.defs#crop): parts of 10000 of the stored file's width and height,
// whose pixel proportion must be its aspect exactly, or readers show the whole picture (apps/api domains/image/image.ts
// acceptedCrop, which `acceptedCrop` here repeats so the page draws what the API keeps).
import type { Attachment } from "svelte/attachments";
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

/**
 * Draws only the crop window of the <img> it is on, covering its tile as the whole picture would (brand's data-picture
 * `object-fit: cover`), once the file loads and the window holds for its pixel size. Set through the CSSOM: the page's
 * CSP refuses style attributes, so a page drawn on the server shows the whole picture until it is hydrated.
 */
export const showCrop =
  (crop: Crop | undefined): Attachment<HTMLImageElement> =>
  (img) => {
    if (crop === undefined) return;
    const apply = () => {
      const held = acceptedCrop({ width: img.naturalWidth, height: img.naturalHeight }, crop);
      const tile = img.parentElement;
      if (held === undefined || tile === null) return;
      const [across, down] = ASPECTS[held.aspect];
      // The window covers the tile: as wide as the tile, or as tall, whichever is larger.
      const wide = `max(100cqw, 100cqh * ${across / down})`;
      const high = `(${wide}) * ${down / across}`;
      tile.style.containerType = "size";
      Object.assign(img.style, {
        objectFit: "fill",
        maxWidth: "none",
        inset: "auto",
        width: `calc(${wide} * ${BASIS / held.width})`,
        height: `calc(${high} * ${BASIS / held.height})`,
        left: `calc((100cqw - ${wide}) / 2 - ${wide} * ${held.x / held.width})`,
        top: `calc((100cqh - ${high}) / 2 - ${high} * ${held.y / held.height})`,
      });
    };
    if (img.complete && img.naturalWidth > 0) apply();
    else img.addEventListener("load", apply, { once: true });
    return () => img.removeEventListener("load", apply);
  };
