// After an enhanced form posts, the focused button is often gone (Follow became Following), and focus falls to <body>.
// These put it back on the nearest control still there, within the form's own section (WCAG 2.2 SC 2.4.3).
import { tick } from "svelte";
import type { SubmitFunction } from "$app/forms";
import type { Attachment } from "svelte/attachments";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const SECTION = "section, [role='region'], [role='dialog'], [role='alertdialog'], main";

const shown = (element: Element) => !element.closest("[hidden]") && element.getClientRects().length > 0;

/**
 * Call before the update; the function it returns, called after it, restores focus near `from` if it was lost. With
 * `moving`, it moves focus there even from where it is now, such as a closing dialog's button about to be removed.
 */
export function holdFocus(from: HTMLElement): (moving?: boolean) => Promise<void> {
  const path: HTMLElement[] = [from];
  for (let at = from.parentElement; at !== null && !path.at(-1)?.matches(SECTION); at = at.parentElement) path.push(at);
  return async (moving = false) => {
    await tick();
    if (!moving && document.activeElement !== null && document.activeElement !== document.body) return;
    for (const home of path) {
      if (!home.isConnected) continue;
      const control = [...home.querySelectorAll<HTMLElement>(FOCUSABLE)].find(shown);
      if (control !== undefined) return control.focus();
      if (home.matches(SECTION)) {
        if (!home.hasAttribute("tabindex")) home.setAttribute("tabindex", "-1");
        return home.focus();
      }
    }
  };
}

/** `use:enhance={keepFocus}`: the default update, then focus back where it was lost. */
export const keepFocus: SubmitFunction = ({ formElement }) => {
  const restore = holdFocus(formElement);
  return async ({ update }) => {
    await update();
    await restore();
  };
};

/** `{@attach focus}` on a notice (with tabindex="-1") a reloaded page shows after a save or a refusal, so focus is not left on the document. */
export const focus: Attachment<HTMLElement> = (node) => {
  node.focus();
  // A reloaded page restores its own scroll after this runs, which can leave the notice off screen on a phone.
  const frame = requestAnimationFrame(() => node.scrollIntoView({ block: "nearest" }));
  return () => cancelAnimationFrame(frame);
};
