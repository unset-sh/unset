// What Sign out asks about (docs/discrepancies.md D006): the open page's unsaved edits and how to save them.

let current: (() => Promise<boolean>) | null = null;

/** The page offers its save while it has unsaved edits; true once saved. The returned function takes it back. */
export function offerSave(save: () => Promise<boolean>): () => void {
  current = save;
  return () => {
    if (current === save) current = null;
  };
}

export const pendingSave = (): (() => Promise<boolean>) | null => current;

/** Set once the member chose to sign out, so a page's leave warning lets the sign-out through. */
export const signOut = { leaving: false };
