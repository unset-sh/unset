// POST /me/cards/<rkey>/visibility: `cid` (the version the editor shows) and `visibility` (public, followers, friends,
// chosen, only-me, or empty to follow the page) for one of the member's cards, and `keep` when `cid` is the one to keep of the card's
// two versions. An endpoint, as POST /me/images is, since
// the card menus sit inside the editor's save <form>. Answers the card's new CID and level as JSON, or a catalog code
// as plain text.
import { AppError } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import type { CardLevel } from "#lib/server/accounts/index.ts";
import type { RequestHandler } from "./$types";
import { only } from "#lib/server/only.ts";
import { plainRefusal as refused } from "#lib/server/route.ts";

const LEVELS: readonly string[] = ["public", "followers", "friends", "chosen", "only-me"] satisfies CardLevel[];
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;
const CID = /^b[a-z2-7]{7,255}$/;

export const POST: RequestHandler = async ({ params, request, locals }) => {
  // The policy requires a session, so the gate sent a visitor to sign in already; this stays closed if that changes.
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const form = await request.formData().catch(() => null);
  const cid = form?.get("cid");
  const level = form?.get("visibility");
  if (typeof cid !== "string" || !CID.test(cid) || typeof level !== "string" || !RKEY.test(params.rkey)) {
    return refused("profile.invalid");
  }
  if (level !== "" && !LEVELS.includes(level)) return refused("profile.invalid");
  const result = await services()
    .accounts.setCardVisibility(
      member.token,
      params.rkey,
      cid,
      level === "" ? null : (level as CardLevel),
      locals.deadline,
      form?.get("keep") === "yes",
    )
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
  return result.ok
    ? Response.json(
        only(
          result.card,
          "cid",
          "visibility",
          "unfinished",
          "late",
          "picturesPublic",
          "picturesStay",
          "picturesRetried",
        ),
      )
    : refused(result.code);
};
