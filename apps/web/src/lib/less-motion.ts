// What scripts ask before they move something. Styles need not: brand's recipes stop theirs for both wishes.
import { prefersReducedMotion } from "svelte/motion";

/** Whether the member asked for less motion, on their device or in Settings › Accessibility. Only in the browser. */
export const wantsLessMotion = (): boolean =>
  prefersReducedMotion.current || document.documentElement.matches('[data-access~="reduce-motion"]');
