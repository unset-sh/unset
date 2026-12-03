// A crop window on a library image (sh.unset.embed.defs#crop): parts of 10000 of the stored file's width and height,
// whose pixel proportion keeps its aspect to within a pixel, or readers show the whole picture. The rule is
// @unset-sh/lexicons/crop `acceptedCrop`, which the API applies too.
import { ASPECTS, type Aspect, BASIS, type Crop, type Pixels } from "@unset-sh/lexicons/crop";

export { acceptedCrop, ASPECTS, type Aspect, type Pixels } from "@unset-sh/lexicons/crop";

/** How far a window may zoom in: to a fifth of the largest window of its aspect. */
export const MAX_ZOOM = 5;

const isSize = (n: number) => Number.isSafeInteger(n) && n >= 1;
const finiteOr = (n: number, fallback: number) => (Number.isFinite(n) ? n : fallback);

/** The largest window of `aspect` on `pixels`, in pixels (not rounded). */
function largest(aspect: Aspect, pixels: Pixels): { readonly width: number; readonly height: number } {
  const [across, down] = ASPECTS[aspect];
  // Full height when the picture is at least as wide as the aspect, else full width.
  return pixels.width * down >= pixels.height * across
    ? { width: (pixels.height * across) / down, height: pixels.height }
    : { width: pixels.width, height: (pixels.width * down) / across };
}

/**
 * The window of `aspect` on `pixels` at `zoom` (1 is the largest window, MAX_ZOOM a fifth of it), centred as near
 * (cx, cy) as it fits, in parts of 10000; undefined when `pixels` is not a size. Rounding to parts of 10000 keeps the
 * proportion within half a part per side, well inside acceptedCrop's pixel.
 */
export function cropAt(
  aspect: Aspect,
  pixels: Pixels,
  centre: { readonly x?: number; readonly y?: number; readonly zoom?: number } = {},
): Crop | undefined {
  if (!isSize(pixels.width) || !isSize(pixels.height)) return undefined;
  const zoom = Math.min(Math.max(finiteOr(centre.zoom ?? 1, 1), 1), MAX_ZOOM);
  const whole = largest(aspect, pixels);
  const width = Math.min(BASIS, Math.max(1, Math.round((whole.width / zoom / pixels.width) * BASIS)));
  const height = Math.min(BASIS, Math.max(1, Math.round((whole.height / zoom / pixels.height) * BASIS)));
  const place = (at: number, size: number) =>
    Math.min(Math.max(Math.round(finiteOr(at, BASIS / 2) - size / 2), 0), BASIS - size);
  return { aspect, x: place(centre.x ?? BASIS / 2, width), y: place(centre.y ?? BASIS / 2, height), width, height };
}

/** How far `crop` is zoomed in: its width against the largest window of its aspect's, from 1 to MAX_ZOOM. */
export function zoomOf(crop: Crop, pixels: Pixels): number {
  if (!isSize(pixels.width) || !isSize(pixels.height) || crop.width < 1) return 1;
  const whole = largest(crop.aspect, pixels);
  const zoom = whole.width / ((crop.width / BASIS) * pixels.width);
  return Math.min(Math.max(finiteOr(zoom, 1), 1), MAX_ZOOM);
}

/** The window's centre, in parts of 10000. */
export const centreOf = (crop: Crop) => ({ x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 });

/** The widest side worth sending: the image worker fits every picture inside 2560 px (apps/image-worker). */
const MAX_SIDE = 2560;

/**
 * A new PNG of just `crop`'s window of `file`, turned upright and fitted inside `maxSide` (2560 px unless given), for a use that stores the
 * cut picture itself (the avatar, a blob with no crop field). The cut is made in the file's own pixels with exactly
 * the window's aspect, so a square is square to the pixel. The canvas writes no metadata. Throws when the browser
 * cannot draw it.
 */
export async function cropFile(file: Blob, crop: Crop, maxSide = MAX_SIDE): Promise<File> {
  const whole = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const { width, height } = whole;
    const [across, down] = ASPECTS[crop.aspect];
    let sw = Math.max(1, Math.min(width, Math.round((crop.width * width) / BASIS)));
    let sh = Math.round((sw * down) / across);
    if (sh > height) {
      sh = height;
      sw = Math.max(1, Math.round((sh * across) / down));
    }
    sh = Math.max(1, sh);
    const sx = Math.min(Math.max(0, Math.round((crop.x * width) / BASIS)), width - sw);
    const sy = Math.min(Math.max(0, Math.round((crop.y * height) / BASIS)), height - sh);
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(sw * scale)), Math.max(1, Math.round(sh * scale)));
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("no 2d canvas");
    context.drawImage(whole, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return new File([await canvas.convertToBlob({ type: "image/png" })], "picture.png", { type: "image/png" });
  } finally {
    whole.close();
  }
}

/** The crop shape closest to a tile `w` by `h`: wide or tall once one side is at least twice the other. */
export function aspectFor({ w, h }: { readonly w: number; readonly h: number }): Aspect {
  return w >= 2 * h ? "2:1" : h >= 2 * w ? "1:2" : "1:1";
}
