// The caller's look: an accent and a typeface pairing, public in their repo so any app can draw their pages with it.
// Each route asks the authorizer about the caller's profile first.
import { Elysia } from "elysia";
import type { Authorizer } from "../../domains/authz/index.ts";
import { authz } from "../../server/http/route-guards.ts";
import { ALWAYS, problem } from "../../server/http/problem.ts";
import { Style } from "../../server/http/schema.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { SessionsPort } from "../session/contracts.ts";
import type { StylesPort } from "./contracts.ts";
import { StyleConflict, StyleEditBody, StyleFailed, StyleRefused } from "./model.ts";

export type StyleDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly styles: StylesPort;
  readonly authorizer: Authorizer;
};

export function styleRoutes({ sessions, styles, authorizer }: StyleDeps) {
  const responses = {
    200: Style,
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
        authz: { resource: "profile", action: "read" },
        response: responses,
        detail: {
          summary: "The caller's look",
          description:
            "Read from the caller's `sh.unset.actor.style/self`. No record, no field, or a value this version does " +
            "not know reads as `default`.",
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
            "Reads the caller's `sh.unset.actor.style/self`, sets the fields given, keeps every other field and " +
            "writes it back with a compare-and-swap on the CID it read: a change made in between answers `conflict` " +
            "and writes nothing. A grant from before the style scope answers `scope_missing`.",
          tags: ["style"],
        },
      },
      async ({ session, body, status }) => {
        const result = await styles.edit(session.did, body);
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
