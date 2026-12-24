// What the editor reads of the page it sits on: the page's data and the save action's last answer.
import type { OwnedCard } from "#lib/card-board/cards.ts";
import type { PageSave } from "#lib/server/accounts/index.ts";
import type { PicturesStay } from "./pictures-public.ts";

export type EditorView = {
  readonly data: {
    /** The cards as the last load read them, with their keys. */
    readonly cards: readonly OwnedCard[];
    /** The public copy of each card whose private one in `cards` differs from it. */
    readonly versions?: readonly OwnedCard[];
    /** The member has no page yet; absent where the cards are not theirs. */
    readonly noPage?: boolean;
    /** The member had a page and it is missing: it takes no card until they choose who sees it. */
    readonly pageGone?: boolean;
    /** Pictures no public card shows can still be opened by anyone. */
    readonly picturesPublic?: boolean;
    /** Some of those are another app's that unset cannot make private. */
    readonly picturesStay?: PicturesStay | undefined;
    /** The last try to do so could not read one of those. */
    readonly picturesRetried?: boolean;
    /** The page shows an audience's read instead of the editor. */
    readonly asPublic: boolean;
    /** Whose page it is; null when it could not be read, and nothing is edited. */
    readonly profile: unknown;
    /** Who the page as a whole is for, which a card's own audience is compared with; null when it could not be read. */
    readonly pageLevel: string | null;
  };
  readonly form?: { readonly error?: string | null; readonly save?: PageSave | null } | null | undefined;
};
