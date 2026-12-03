// What a member types to confirm deleting their unset.sh account: their handle when it verifies, else their DID, so
// the confirmation names the account being deleted rather than a word anyone could type.

/** The account as Settings › Account shows it: the DID, and the handle only when it verified. */
export type ShownAccount = { readonly did: string; readonly handle: string | null };

/** The text the member is asked to type: `@handle`, or the DID when no handle verified. */
export const confirmationOf = (account: ShownAccount): string =>
  account.handle === null ? account.did : `@${account.handle}`;

/**
 * Whether `typed` names this account. A handle matches with or without its `@` and in any case, as handles are
 * case-insensitive (https://atproto.com/specs/handle); a DID must match exactly. Surrounding spaces are ignored.
 */
export function confirmsDeletion(typed: string, account: ShownAccount): boolean {
  const text = typed.trim();
  if (account.handle === null) return text === account.did;
  return text.replace(/^@/, "").toLowerCase() === account.handle.toLowerCase();
}
