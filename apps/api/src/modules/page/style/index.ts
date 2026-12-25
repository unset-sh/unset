// The caller's look: an accent and a typeface pairing, public in their repo so any app can draw their pages with it.
// Each route asks the authorizer about the caller's profile first.
import { Elysia } from "elysia";
import type { Authorizer } from "../../../shared/authz/index.ts";
import type { createStyles } from "../../../shared/documents/style.ts";
import { authz } from "../../../shared/http/route-guards.ts";
import { ALWAYS, problem, refuseStore } from "../../../shared/http/problem.ts";
import type { SessionsPort } from "../../session/contracts.ts";
import { OwnStyle, StyleConflict, StyleEditBody, StyleFailed, StyleRefused } from "./model.ts";

export type StyleDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly styles: ReturnType<typeof createStyles>;
  readonly authorizer: Authorizer;
};

export function plugin({ sessions, styles, authorizer }: StyleDeps) {
  const responses = {
    200: OwnStyle,
    401: StyleRefused[401],
    403: StyleRefused[403],
    502: StyleFailed,
    503: StyleRefused[503],
    ...ALWAYS,
  };
  return new Elysia({ name: "style" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/style",
      {
        authz: { resource: "profile", action: "read", whileInactive: "own page" },
        response: responses,
        detail: {
          summary: "The caller's look",
          description:
            "Read from the `style` of the caller's main page, else from their earlier `sh.unset.actor.style/self`. No " +
            "look, no field, or a value this version does not know reads as `default`. `cid` is the look's version, " +
            "empty while there is none; an edit sends it.",
          tags: ["style"],
        },
      },
      async ({ session, status }) => {
        const result = await styles.get(session.did);
        if (result.ok) return result.style;
        return refuseStore(status, result.reason);
      },
    )
    .patch(
      "/me/style",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: StyleEditBody,
        response: { ...responses, 409: StyleConflict },
        detail: {
          summary: "Change the caller's look",
          description:
            "Sets the fields given in the main page's `style`, keeps every other field of the look and of the page, and " +
            "writes it back with a compare-and-swap. `cid` is the version the edit was chosen over: a look changed " +
            "since answers `conflict` and writes nothing, unless it already holds the choice. A caller without a page " +
            "gets `no_page` and nothing is written. A first card makes their page, or, where `GET /me/page/documents` says " +
            "`pageGone`, choosing who sees it; the same edit is then saved.",
          tags: ["style"],
        },
      },
      async ({ session, body: { cid, ...edit }, status }) => {
        const result = await styles.edit(session.did, edit, cid);
        if (result.ok) return result.style;
        if (result.reason === "conflict" || result.reason === "no_page")
          return status(409, problem(409, result.reason));
        return refuseStore(status, result.reason);
      },
    );
}
