import type { Attachment } from "svelte/attachments";

/**
 * Calls `broken` when the image fails to load, also when it failed before hydration. An `onerror` prop would make
 * Svelte's server render write `onerror="this.__e=event"` into the HTML, an inline handler the CSP refuses.
 */
export function whenBroken(broken: () => void): Attachment<HTMLImageElement> {
  return (image) => {
    if (image.complete && image.naturalWidth === 0 && image.getAttribute("src")) broken();
    image.addEventListener("error", broken);
    return () => image.removeEventListener("error", broken);
  };
}
