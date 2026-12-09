// Who sees one saved card: sent at once rather than with the next save.
import { resolve } from "$app/paths";
import { isErrorCode, messageOf } from "#lib/errors/index.ts";
import { type CardPrivacy, PRIVACY_NAMES } from "#lib/components/profile/card-actions.ts";
import type { Draft } from "./drafts.ts";

/**
 * Who sees one saved card, at once rather than at the next save: the card may move between the member's repo and
 * their personal space, and its CID changes with it. A refusal is said and the card stays as it was.
 */
export async function setPrivacy(
  draft: Draft,
  level: CardPrivacy | null,
  name: string,
  announce: (message: string) => unknown,
) {
  const body = new FormData();
  body.append("cid", draft.cid);
  body.append("visibility", level ?? "");
  const response = await fetch(resolve("/(app)/me/cards/[rkey]/visibility", { rkey: draft.rkey }), {
    method: "POST",
    body,
    redirect: "manual",
  }).catch(() => null);
  const label = PRIVACY_NAMES.find(([value]) => value === level)?.[1] ?? "";
  const card = response?.ok
    ? ((await response.json().catch(() => null)) as { cid: string; visibility?: CardPrivacy } | null)
    : null;
  if (card !== null) {
    draft.cid = card.cid;
    draft.visibility = card.visibility ?? null;
    void announce(
      level === null ? `${name} follows the page. Saved.` : `${name}: seen by ${label.toLowerCase()}. Saved.`,
    );
    return;
  }
  const code =
    response === null || response.ok
      ? ""
      : response.type === "opaqueredirect"
        ? "login.session_ended"
        : (await response.text().catch(() => "")).trim();
  // The sign-in predates the space permission (adapters/atproto/oauth/scopes.ts SPACE_SCOPE).
  if (code === "profile.sign_in_again") {
    void announce("Private cards need a fresh sign-in. Sign in again, then choose who sees it.");
    return;
  }
  void announce(messageOf(isErrorCode(code) ? code : "profile.pds_unavailable"));
}
