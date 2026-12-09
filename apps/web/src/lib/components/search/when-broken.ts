import type { Attachment } from "svelte/attachments";

/** Calls `broken` when the image fails to load, also before hydration; an `onerror` prop would write an inline handler the CSP refuses. */
export function whenBroken(broken: () => void): Attachment<HTMLImageElement> {
  return (image) => {
    if (image.complete && image.naturalWidth === 0 && image.getAttribute("src")) broken();
    image.addEventListener("error", broken);
    return () => image.removeEventListener("error", broken);
  };
}
