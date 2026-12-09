// The app's keyboard shortcuts: the list the shortcuts dialog shows (shortcuts-dialog.svelte), and the two-key "go to"
// sequences the top bar runs (G, then a letter), as GitHub and Gmail have them. Keys without Ctrl, Command or Alt can be
// turned off in that dialog (WCAG 2.2 SC 2.1.4); the choice is kept in this browser only.

export type Shortcut = { readonly keys: readonly string[]; readonly label: string };
export type ShortcutGroup = { readonly heading: string; readonly shortcuts: readonly Shortcut[] };

/** Where G and a letter go. `page` is the member's own page and `messages` the chat page: the top bar knows both. */
export const GO_TO = {
  h: "home",
  e: "explore",
  n: "notifications",
  i: "pictures",
  p: "page",
  m: "messages",
  s: "settings",
} as const;
export type GoTarget = (typeof GO_TO)[keyof typeof GO_TO];

const GO_LABELS: Record<GoTarget, string> = {
  home: "Go to Dashboard",
  explore: "Go to Explore",
  notifications: "Go to Notifications",
  pictures: "Go to your pictures",
  page: "Go to your page",
  messages: "Go to Messages",
  settings: "Go to Settings",
};

/** How long after G its letter may come. */
const SEQUENCE_MS = 1200;
let goPressedAt = Number.NEGATIVE_INFINITY;

/** G was pressed and its letter may still come, so a page's own one-key shortcut leaves that letter alone. */
export function goPending(): boolean {
  return performance.now() - goPressedAt < SEQUENCE_MS;
}

/** Runs the "go to" sequence one key further: the target G and this letter name, if they do. */
export function goKey(key: string): GoTarget | undefined {
  const step = goStep(goPending(), key);
  goPressedAt = step.started ? performance.now() : Number.NEGATIVE_INFINITY;
  return step.target;
}

const SPOKEN: Readonly<Record<string, string>> = {
  "⌘": "Command",
  "/": "Slash",
  "?": "Question mark",
  Esc: "Escape",
  Arrows: "arrow keys",
};

/** A key as a screen reader should say it: symbols by name, letters and words as they are. */
export function spokenKey(key: string): string {
  return SPOKEN[key] ?? key;
}

/** The list the shortcuts dialog shows. `modifier` is ⌘ on Apple devices and Ctrl elsewhere. */
export function shortcutGroups(modifier: string, signedIn: boolean): readonly ShortcutGroup[] {
  const general: Shortcut[] = [
    { keys: [modifier, "K"], label: "Open the command menu" },
    { keys: ["/"], label: "Type in the search field" },
    { keys: ["?"], label: "Show these shortcuts" },
    { keys: ["Esc"], label: "Close a menu or dialog" },
  ];
  const goTo = Object.entries(GO_TO)
    .filter(([, target]) => signedIn || target === "home" || target === "explore")
    .map(([key, target]): Shortcut => ({ keys: ["G", key.toUpperCase()], label: GO_LABELS[target] }));
  const groups: ShortcutGroup[] = [
    { heading: "Everywhere", shortcuts: general },
    { heading: "Go to", shortcuts: goTo },
  ];
  if (!signedIn) return groups;
  return [
    ...groups,
    {
      heading: "Editing your page",
      shortcuts: [
        { keys: ["N"], label: "Add a card" },
        { keys: [modifier, "S"], label: "Save" },
        { keys: [modifier, "Z"], label: "Undo the last change" },
        { keys: ["Alt", "Arrows"], label: "Move the selected card" },
        { keys: ["Shift", "Arrows"], label: "Resize the selected card" },
        { keys: ["Enter"], label: "Write in or open the selected card" },
        { keys: ["Delete"], label: "Delete the selected card" },
        { keys: ["Shift", "F10"], label: "Open the selected card's menu" },
      ],
    },
  ];
}

/**
 * Whether a key press is a bare printable key the page may take as a shortcut: no Ctrl, Command or Alt, not while
 * composing, and not typed into a field, an editable area, or a dialog or menu that has its own keys.
 */
export function bareKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return false;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return true;
  if (target.isContentEditable || target.matches("input, textarea, select")) return false;
  return target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') === null;
}

/** The "go to" sequence after `key`: the target it names, or whether G started one. */
export function goStep(started: boolean, key: string): { readonly target?: GoTarget; readonly started: boolean } {
  const lower = key.toLowerCase();
  if (!started) return { started: lower === "g" };
  const target = (GO_TO as Record<string, GoTarget>)[lower];
  return target === undefined ? { started: false } : { target, started: false };
}

const STORAGE_KEY = "unset.single-key-shortcuts";
let chosen: boolean | null = null;

/** Whether single-key shortcuts are on in this browser: on unless the member turned them off. */
export function singleKeysOn(): boolean {
  if (chosen !== null) return chosen;
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

/** Turns single-key shortcuts on or off; where storage is refused, only until the page is left. */
export function setSingleKeys(on: boolean): void {
  chosen = on;
  try {
    if (on) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, "off");
  } catch {
    return;
  }
}
