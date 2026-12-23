import { untrack } from "svelte";

/**
 * What a form was opened on, whose version (`cid`) its save names. A later read of the page takes its place, except one
 * with other values while the form holds unsaved ones: the save then names the older version and is refused, so the
 * member is shown the change before they replace it. `first` is what an answer to the form's last save gave; its `cid` is
 * null when that save named no version, and the form then names none either.
 */
export function openedVersion<T extends { readonly cid: string | null }>(options: {
  readonly read: () => T | null;
  readonly first: T | null;
  readonly unsaved: () => boolean;
  /** Whether both hold the same values in this form's fields. */
  readonly same: (one: T, other: T) => boolean;
}) {
  let held = options.first;
  let current = $derived.by<T | null>(() => {
    const now = options.read();
    if (now !== null && (held === null || !untrack(options.unsaved) || options.same(now, held))) held = now;
    return held;
  });
  return {
    get current() {
      return current;
    },
    /** What an answer to a save gave: the record as it was saved, or as it is after a conflict. */
    set current(value: T | null) {
      held = value;
      current = value;
    },
  };
}
