// After an enhanced form posts, the page redraws from the answer, and the button that had focus is often gone: Follow
// became Following, an answered request lost its buttons, an unblocked row left the list. The browser then puts focus
// on <body>, so a keyboard or screen reader user starts again from the top (WCAG 2.2 SC 2.4.3). These put it back on
// the nearest control that is still there, within the form's own section of the page.
import { tick } from "svelte";
import type { SubmitFunction } from "$app/forms";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const SECTION = "section, [role='region'], [role='dialog'], [role='alertdialog'], main";

const shown = (element: Element) => !element.closest("[hidden]") && element.getClientRects().length > 0;

/** Call before the form's update; the function it returns, called after the update, restores focus if it was lost. */
export function holdFocus(form: HTMLFormElement): () => Promise<void> {
  const path: HTMLElement[] = [form];
  for (let at = form.parentElement; at !== null && !path.at(-1)?.matches(SECTION); at = at.parentElement) path.push(at);
  return async () => {
    await tick();
    if (document.activeElement !== null && document.activeElement !== document.body) return;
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
