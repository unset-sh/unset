// A native popover's trigger (popovertarget) does not expose its open state to assistive technology: Chromium's
// accessibility tree shows no expanded state for it (checked with Playwright's ariaSnapshot on a bare
// <button popovertarget>), and the HTML spec gives the trigger no aria-expanded. This mirrors the popover's state
// onto its triggers as aria-expanded, from the popover's `toggle` event (HTML Standard, popover toggle events).

function triggersOf(popover: Element): Element[] {
  return popover.id === "" ? [] : [...document.querySelectorAll(`[popovertarget="${CSS.escape(popover.id)}"]`)];
}

function mirror(popover: Element, open: boolean) {
  for (const trigger of triggersOf(popover)) trigger.setAttribute("aria-expanded", String(open));
}

/** Keeps every popover trigger's aria-expanded in step with its popover. Returns the function that stops it. */
export function mirrorPopoverState(): () => void {
  for (const popover of document.querySelectorAll("[popover]")) mirror(popover, popover.matches(":popover-open"));
  const onToggle = (event: Event) => {
    if (event.target instanceof Element && event.target.hasAttribute("popover")) {
      mirror(event.target, event.target.matches(":popover-open"));
    }
  };
  // `toggle` does not bubble, so it is heard in the capture phase.
  document.addEventListener("toggle", onToggle, true);
  return () => document.removeEventListener("toggle", onToggle, true);
}
