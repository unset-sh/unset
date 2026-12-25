// The caller's look: an accent and a typeface pairing, public in their repo so any app can draw their pages with it.
// Each route asks the authorizer about the caller's profile first.
import { Elysia } from "elysia";
import type { Authorizer } from "../../../shared/authz/index.ts";
import type { createStyles } from "../../../shared/documents/style.ts";
import { authz } from "../../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../../shared/http/problem.ts";
import { unreachable } from "../../../utils/unreachable.ts";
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
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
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
            "Sets the fields given in the main page's `style` (with no page yet, in the earlier " +
            "`sh.unset.actor.style/self`), keeps every other field of the look and of the page, and " +
            "writes it back with a compare-and-swap. `cid` is the version the edit was chosen over: a look changed " +
            "since answers `conflict` and writes nothing, unless it already holds the choice. With no page yet, a grant " +
            "from before the style scope answers `scope_missing`.",
          tags: ["style"],
        },
      },
      async ({ session, body: { cid, ...edit }, status }) => {
        const result = await styles.edit(session.did, edit, cid);
        if (result.ok) return result.style;
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "conflict":
            return status(409, problem(409, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    );
}
