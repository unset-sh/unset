// Names kept for Unset's own accounts, so no one else passes as staff. Compared after NFKD with marks dropped, then
// NFKC, lowercased, keeping only letters and digits; lookalike letters from other scripts are left to the official
// badge.

export const RESERVED_NAMES = ["unset", "support", "admin", "moderator", "staff", "security", "help"] as const;

const WHOLLY_RESERVED = new RegExp(`^(?:${RESERVED_NAMES.join("|")})+$`, "u");

const folded = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** Whether `text`, a display name or a handle's first label, is made only of reserved names. */
export function isReservedName(text: string): boolean {
  return WHOLLY_RESERVED.test(folded(text));
}
