// Names kept for Unset's own accounts (Alex, 2026-12-08), so no one else passes as staff by name or community handle.
// Compared after NFKD with marks dropped, then NFKC, lowercased, with everything but letters and digits removed:
// "Unset Support", "UNSET_support" and "Ｓｕｐｐｏｒｔ" all match. Lookalike letters from other scripts are not
// caught; the official badge and the handle shown under every name cover those.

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
