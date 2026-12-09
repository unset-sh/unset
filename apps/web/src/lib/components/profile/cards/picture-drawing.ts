// A picture tile's drawing (an <img> of a library image, lib/image-library/library-image.ts) tells its tile when it can't
// be drawn, so the tile drops it and shows its placeholder (brand's data-picture: the sunken surface and photo icon).
import type { Attachment } from "svelte/attachments";

/** Calls `broken` once the image fails, on its `error` event or at once if it failed before hydration; an inline `onerror` is refused by the script-src. */
export const onBroken =
  (broken: () => void): Attachment<HTMLImageElement> =>
  (img) => {
    if (img.complete && img.naturalWidth === 0) {
      broken();
      return;
    }
    img.addEventListener("error", broken, { once: true });
    return () => img.removeEventListener("error", broken);
  };
