// A picture tile's drawing (an <img> of a library image, lib/image-library/library-image.ts) tells its tile when it can't
// be drawn, so the tile drops it and shows its placeholder (brand's data-picture: the sunken surface and photo icon).
import type { Attachment } from "svelte/attachments";

/**
 * Calls `broken` once the image fails: on its `error` event, or at once if it failed before the page was hydrated.
 * Svelte replays an early error only through the inline `onerror="this.__e=event"` it writes in server markup
 * (svelte 5.57.3 compiler/phases/3-transform/server/visitors/shared/element.js, client/dom/elements/events.js
 * `replay_events`), and the app's script-src refuses inline handlers. So the listener is attached here, writing no
 * attribute, and an image the browser already gave up on (`complete` with no width:
 * https://html.spec.whatwg.org/multipage/embedded-content.html#dom-img-complete) counts as failed.
 */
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
