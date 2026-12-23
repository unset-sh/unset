/**
 * The site's right-click menu. The shell owns one menu; a page or component registers a provider on an element with
 * `{@attach contextActions(...)}`, and a right-click collects the providers on the element and its ancestors, innermost
 * first, after the defaults for what was clicked. Shift + right-click, and a text field no provider claimed, keep the
 * browser's menu; a touch long-press keeps the browser's selection handles.
 */
import type { Attachment } from "svelte/attachments";
import type { IconName } from "@unset-sh/ui/components/icon/index.js";

export type ContextAction = {
  /** What the row shows, and its accessible name unless `ariaLabel` gives another. */
  label: string;
  /** The row's accessible name when the label alone says too little ("2×1" is "2 wide, 1 tall"). */
  ariaLabel?: string;
  /** The keys that do the same outside the menu ("Alt ←"), shown at the row's end and not read out. */
  shortcut?: string;
  icon?: IconName;
  disabled?: boolean;
  destructive?: boolean;
  /** Set on a choice among several (a radio row): whether this one is the current choice. */
  checked?: boolean;
  /** Set on a row that turns on and off by itself (a checkbox row): whether it is on. */
  on?: boolean;
  /** A rejection is announced as "The browser did not allow that." rather than lost. */
  onSelect: () => void | Promise<void>;
};

export type ContextGroup = {
  heading?: string;
  actions: ContextAction[];
  /** Lays a radio group out as brand's menu grid of this many columns (data-menu-grid, data-columns 1 to 5). */
  columns?: number;
  /** Folds the rows (plain, radio or grid) into a submenu opened from one row named by `heading` ("Turn into ▸"), so
   * a long list does not push the rows after it off a phone's screen. */
  submenu?: boolean;
};

/** What a provider adds for one right-click, read when the menu opens. */
export type Contribution = {
  groups: ContextGroup[];
  /** The id of the control focus goes to when the menu closes, or null to give it back to where it was. */
  closeFocus?: (() => string | null) | undefined;
  /** Replaces the closing line that says how to reach the browser's menu. */
  hint?: string | undefined;
  /** False when links inside never leave the page (an editor), so the menu offers no link rows for them. */
  links?: boolean;
};

export type ContextProvider = (target: Element) => Contribution;

const providers = new WeakMap<Element, ContextProvider>();

/** Registers `provider` for right-clicks inside the element it is attached to. */
export function contextActions(provider: ContextProvider): Attachment<HTMLElement> {
  return (node) => {
    providers.set(node, provider);
    return () => void providers.delete(node);
  };
}

/** Whether a context-menu event opens our menu. The Menu key and Shift+F10 arrive with no button and no Shift. */
export function opensMenu(event: { shiftKey: boolean; pointerType?: string }): boolean {
  return !event.shiftKey && event.pointerType !== "touch";
}

export const BROWSER_MENU_HINT = "Shift + right-click for the browser's menu.";

const OPENABLE = new Set(["http:", "https:", "mailto:"]);

/**
 * `address`, a page here, as it may be handed on: without the member's own bookmark it was opened from, and the card that
 * bookmark names, which may be one shared with few (routes/(app)/me/bookmarks).
 */
export function sharedAddress(address: string): string {
  const plain = new URL(address);
  if (!plain.searchParams.has("bookmark")) return address;
  plain.searchParams.delete("bookmark");
  plain.hash = "";
  return plain.href;
}

/** A link's rows, or none for an address the browser would not open from a page (javascript:, data:, a bad URL). */
export function linkGroup(link: { href: string }, openInNewTab: (href: string) => void): ContextGroup[] {
  let url: URL;
  try {
    url = new URL(link.href);
  } catch {
    return [];
  }
  if (!OPENABLE.has(url.protocol)) return [];
  return [
    {
      actions: [
        { label: "Open in new tab", onSelect: () => openInNewTab(url.href) },
        {
          label: "Copy link address",
          onSelect: () =>
            navigator.clipboard.writeText(
              url.origin === globalThis.location?.origin ? sharedAddress(url.href) : url.href,
            ),
        },
      ],
    },
  ];
}

const EDITABLE = 'input, textarea, select, [contenteditable="true"]';

export type Collected = Contribution & { hint: string };

/** What a right-click on `target` offers, or null when the browser's own menu should open. `selected` is the text selected now, read before the menu takes focus. */
export function collect(
  target: Element,
  selected: string,
  openInNewTab: (href: string) => void,
  page: ContextGroup[],
): Collected | null {
  const groups: ContextGroup[] = [];
  let closeFocus: Contribution["closeFocus"];
  let hint: string | undefined;
  let claimed = false;
  let links = true;

  for (let at: Element | null = target; at !== null; at = at.parentElement) {
    const provider = providers.get(at);
    if (provider === undefined) continue;
    const contribution = provider(target);
    claimed = true;
    groups.push(...contribution.groups);
    closeFocus ??= contribution.closeFocus;
    hint ??= contribution.hint;
    if (contribution.links === false) links = false;
  }

  // An SVG link's href is not a string, and is left to the browser.
  const link = links ? target.closest("a[href]") : null;
  if (link !== null && "href" in link && typeof link.href === "string") {
    groups.unshift(...linkGroup({ href: link.href }, openInNewTab));
  }

  const editable = target.closest(EDITABLE) !== null;
  if (editable && !claimed) return null;
  if (!editable && selected !== "") {
    groups.unshift({ actions: [{ label: "Copy", onSelect: () => navigator.clipboard.writeText(selected) }] });
  }
  if (groups.length === 0) groups.push(...page);
  return { groups, closeFocus, hint: hint ?? BROWSER_MENU_HINT };
}
