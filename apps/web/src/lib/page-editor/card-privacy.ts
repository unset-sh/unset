// Who sees one saved card: sent at once rather than with the next save.
import { naming } from "#lib/shell/opened-for.ts";
import { refreshAll } from "$app/navigation";
import { resolve } from "$app/paths";
import { isErrorCode, messageOf } from "#lib/errors/index.ts";
import { type CardPrivacy, PRIVACY_NAMES } from "#lib/page-editor/card-actions.ts";
import { type PicturesLeft, picturesLeft, type PicturesStay } from "./pictures-public.ts";
import { CARD_MOVING, notOnlyYet } from "./still-moving.ts";
import type { Draft } from "./drafts.ts";

/**
 * Sets who sees one saved card at once. The card may move between the member's repo and personal space, changing its
 * CID. `onleft` gets what it left public, for the notice above the board. `member`: whom the editor was opened by. `keep`: of its two versions, the CID of the one to keep. Answers whether it was done.
 */
export async function setPrivacy(
  member: string | null,
  draft: Draft,
  level: CardPrivacy | null,
  name: string,
  announce: (message: string) => unknown,
  onleft: (answer: PicturesLeft) => unknown,
  keep?: string,
) {
  const body = new FormData();
  body.append("cid", keep ?? draft.cid);
  if (keep !== undefined) body.append("keep", "yes");
  body.append("visibility", level ?? "");
  const response = await fetch(naming(resolve("/(app)/me/cards/[rkey]/visibility", { rkey: draft.rkey }), member), {
    method: "POST",
    body,
    redirect: "manual",
  }).catch(() => null);
  const label = PRIVACY_NAMES.find(([value]) => value === level)?.[1] ?? "";
  const card = response?.ok
    ? ((await response.json().catch(() => null)) as {
        cid: string;
        visibility?: CardPrivacy;
        unfinished?: "moving";
        late?: true;
        picturesPublic?: true;
        picturesStay?: PicturesStay;
        picturesRetried?: true;
      } | null)
    : null;
  if (card !== null) {
    draft.cid = card.cid;
    draft.visibility = card.visibility ?? null;
    draft.unfinished = card.unfinished ?? null;
    draft.deleting = false;
    draft.putBack = false;
    const left = picturesLeft(card);
    const said =
      card.unfinished === "moving"
        ? `${name}: ${notOnlyYet(level)}. ${CARD_MOVING}`
        : level === null
          ? `${name} follows the page. Saved.`
          : `${name}: ${left !== "" ? "set to" : "seen by"} ${label.toLowerCase()}. Saved.`;
    if (left !== "") {
      void announce(`${said} ${left}`);
      onleft(card);
      await refreshAll();
      return true;
    }
    void announce(card.late === true ? `${said} It may take a little longer to reach them.` : said);
    return true;
  }
  const code =
    response === null || response.ok
      ? ""
      : response.type === "opaqueredirect"
        ? "login.session_ended"
        : (await response.text().catch(() => "")).trim();
  // The sign-in predates the space permission (libs/atproto/oauth/scopes.ts SPACE_SCOPE).
  if (code === "profile.sign_in_again") {
    void announce("Private cards need a fresh sign-in. Sign in again, then choose who sees it.");
    return false;
  }
  void announce(messageOf(isErrorCode(code) ? code : "profile.pds_unavailable"));
  return false;
}
