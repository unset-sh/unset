import { Elysia } from "elysia";
import type { Did } from "../../identity/index.ts";
import { createNoticeLimit } from "../notice-limit.ts";
import type { SpaceNotify, Watched } from "../space-notify.ts";
import { authz, type AuthzDeps } from "../../http/route-guards.ts";
import { ALWAYS, problem } from "../../http/problem.ts";
import { ConfirmAnswer, ConfirmBody, NotOurs, Unavailable, UpdateAnswer, UpdateBody } from "./model.ts";

export type SpaceSyncDeps = AuthzDeps & {
  readonly spaceNotify?: Pick<SpaceNotify, "owner">;
  readonly graphChanged: (did: Did) => Promise<void>;
  /** As `graphChanged`, with a visit in a minute instead of now (../notice-limit.ts). */
  readonly graphChangedLater: (did: Did) => Promise<void>;
  /** The member's private space changed, so their notification settings may have. */
  readonly settingsChanged: (did: Did) => Promise<void>;
};

export function plugin({
  spaceNotify,
  graphChanged,
  graphChangedLater,
  settingsChanged,
  sessions,
  authorizer,
}: SpaceSyncDeps) {
  const atOnce = createNoticeLimit();
  // The settings' copy is only marked as old, which asks no other server anything, so that is not put off.
  const changedFor = ({ kind }: Watched, space: string) => {
    if (kind === "private") return settingsChanged;
    return atOnce(space) ? graphChanged : graphChangedLater;
  };
  return new Elysia({ name: "space-sync" })
    .use(authz({ sessions, authorizer }))
    .post(
      "/xrpc/com.atproto.space.confirmRegistration",
      {
        public: true,
        body: ConfirmBody,
        response: { 200: ConfirmAnswer, ...NotOurs, ...ALWAYS },
        detail: {
          summary: "A member's space host confirms a registration unset asked for",
          description: "Echoes the challenge when the token is one unset issued for that space.",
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
          summary: "A member's space host says their inbox or private space changed",
          description:
            "With a token unset issued for that space: an inbox's owner is visited by the graph job, at once or, when told of often, within a minute; " +
            "a private space's owner has unset's copy of their notification settings dropped.",
          tags: ["graph"],
        },
      },
      async ({ body, status }) => {
        const watched = spaceNotify?.owner(body.space, body.token) ?? null;
        if (watched === null) return status(403, problem(403, "forbidden"));
        const queued = await changedFor(
          watched,
          body.space,
        )(watched.owner).then(
          () => true,
          () => false,
        );
        return queued ? {} : status(503, problem(503, "failed"));
      },
    );
}
