import { Elysia } from "elysia";
import type { Did } from "../../domains/identity/index.ts";
import type { SpaceNotify } from "../../domains/graph/space-notify.ts";
import { authz, type AuthzDeps } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { ConfirmAnswer, ConfirmBody, NotOurs, Unavailable, UpdateAnswer, UpdateBody } from "./model.ts";

export type SpaceSyncDeps = AuthzDeps & {
  readonly spaceNotify?: Pick<SpaceNotify, "owner">;
  readonly graphChanged: (did: Did) => Promise<void>;
};

export function spaceSyncRoutes({ spaceNotify, graphChanged, sessions, authorizer }: SpaceSyncDeps) {
  return new Elysia({ name: "space-sync" })
    .use(authz({ sessions, authorizer }))
    .post(
      "/xrpc/com.atproto.space.confirmRegistration",
      {
        public: true,
        body: ConfirmBody,
        response: { 200: ConfirmAnswer, ...NotOurs, ...ALWAYS },
        detail: {
          summary: "A member's space host confirms the inbox registration unset asked for",
          description: "Echoes the challenge when the token is one unset issued for that inbox space.",
          tags: ["graph"],
        },
      },
      ({ body, status }) =>
        spaceNotify?.owner(body.space, body.token)
          ? { challenge: body.challenge }
          : status(403, problem(403, "forbidden")),
    )
    .post(
      "/xrpc/com.atproto.space.notifySpaceUpdate",
      {
        public: true,
        body: UpdateBody,
        response: { 200: UpdateAnswer, ...NotOurs, ...Unavailable, ...ALWAYS },
        detail: {
          summary: "A member's space host says their inbox space changed",
          description:
            "With a token unset issued for that inbox, the member is queued for the graph worker's next visit.",
          tags: ["graph"],
        },
      },
      async ({ body, status }) => {
        const owner = spaceNotify?.owner(body.space, body.token) ?? null;
        if (owner === null) return status(403, problem(403, "forbidden"));
        const queued = await graphChanged(owner).then(
          () => true,
          () => false,
        );
        return queued ? {} : status(503, problem(503, "failed"));
      },
    );
}
