// What a new community's names may be: counted in graphemes as the group host counts them, and names kept for Unset's
// own accounts refused to anyone else. The name is plain text on one line, as a member's own display name is, and the
// description plain text.
import { isReservedName } from "../../shared/identity/index.ts";
import { fitsGraphemes } from "../../shared/graphemes.ts";
import { isPlainName, isPlainText } from "../../shared/records/member-text.ts";

/** org.atgrp.internal.provisionGroup takes at most this many graphemes for the display name. */
export const DISPLAY_NAME_GRAPHEMES = 64;
/** org.atgrp.internal.provisionGroup takes at most this many graphemes for the description. */
export const DESCRIPTION_GRAPHEMES = 300;

export type FoundingNames = { readonly name: string; readonly displayName: string; readonly description?: string };

export type FoundingCheck =
  | { readonly ok: true; readonly displayName: string; readonly description?: string }
  | { readonly ok: false; readonly refusal: "invalid_request" | "handle_taken" | "name_reserved" };

/** The names trimmed (an empty description left out), or why they are refused. An official account may take a reserved name. */
export function checkFounding({ name, displayName, description }: FoundingNames, official: boolean): FoundingCheck {
  const shown = displayName.trim();
  const about = description?.trim();
  if (
    shown === "" ||
    !isPlainName(shown) ||
    !fitsGraphemes(shown, DISPLAY_NAME_GRAPHEMES) ||
    (about !== undefined && (!isPlainText(about, true) || !fitsGraphemes(about, DESCRIPTION_GRAPHEMES)))
  )
    return { ok: false, refusal: "invalid_request" };
  if (!official && isReservedName(name)) return { ok: false, refusal: "handle_taken" };
  if (!official && isReservedName(shown)) return { ok: false, refusal: "name_reserved" };
  return { ok: true, displayName: shown, ...(about ? { description: about } : {}) };
}
