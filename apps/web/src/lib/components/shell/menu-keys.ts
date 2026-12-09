// Arrow keys for the shell's popover menus: Up and Down move between the menu's links and buttons, wrapping round, and
// Home and End go to the first and last. Tab still walks them as before, as a disclosure's links do.
const FOCUSABLE = "a[href], button:not([disabled])";

/** The element the key moves focus to, from the items in reading order; undefined leaves the key alone. */
export function menuTarget<T>(items: readonly T[], current: T | null, key: string): T | undefined {
  if (items.length === 0) return undefined;
  const at = current === null ? -1 : items.indexOf(current);
  if (key === "Home") return items[0];
  if (key === "End") return items.at(-1);
  if (key === "ArrowDown") return items[(at + 1) % items.length];
  if (key === "ArrowUp") return items[at <= 0 ? items.length - 1 : at - 1];
  return undefined;
}

/** A popover's keydown handler that moves focus by `menuTarget`. */
export function menuKeys(event: KeyboardEvent & { currentTarget: HTMLElement }): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const target = menuTarget(items, active !== null && items.includes(active) ? active : null, event.key);
  if (target === undefined) return;
  event.preventDefault();
  target.focus();
}
