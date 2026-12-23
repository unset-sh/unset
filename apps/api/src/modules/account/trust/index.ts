// The caller's standing as a new member: whether they are limited, why, when the limits lift by themselves, which of
// the ways to lift them early they already meet, and today's use of each allowance (src/shared/trust.ts).
import { Elysia } from "elysia";
import type { Authorizer } from "../../../shared/authz/index.ts";
import { DAILY_LIMITS, WAYS_TO_LIFT } from "../../../shared/trust.ts";
import { authz } from "../../../shared/http/route-guards.ts";
import { ALWAYS, Problem, problem } from "../../../shared/http/problem.ts";
import type { SessionsPort } from "../../session/contracts.ts";
import type { TrustStatusPort } from "./contracts.ts";
import { TrustBody } from "./model.ts";

export type TrustDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly authorizer: Authorizer;
  readonly trustStatus: TrustStatusPort;
};

export function plugin({ sessions, authorizer, trustStatus }: TrustDeps) {
  return new Elysia({ name: "trust" }).use(authz({ sessions, authorizer })).get(
    "/me/trust",
    {
      authz: { resource: "profile", action: "read", whileInactive: "own account" },
      response: {
        200: TrustBody,
        401: Problem(401, ["no_session"]),
        403: Problem(403, ["untrusted_origin", "forbidden"]),
        503: Problem(503, ["authorization_unavailable", "trust_unavailable"]),
        ...ALWAYS,
      },
      detail: {
        summary: "The caller's limits as a new member, and how to lift them",
        description:
          "A new member is limited for seven days after they joined: " +
          `${DAILY_LIMITS.follow} follows, ${DAILY_LIMITS.friend} friend requests and ${DAILY_LIMITS.upload} picture ` +
          "uploads a day, no new conversation with someone who does not follow them, and no founding a community. " +
          "`used` is null while today's count cannot be read. " +
          `The limits lift early once ${WAYS_TO_LIFT} of the \`ways\` are met; this call looks at them again now. ` +
          "`reported`: a report holds the limits past the seven days and the page does not count; it is said only once " +
          "those days are over. `moderator`: only a " +
          "moderator lifts them. Only the resulting standing is kept, never the ways.",
        tags: ["trust"],
      },
    },
    async ({ session, status }) => {
      try {
        const { standing, ways } = await trustStatus.review(session.did);
        if (!standing.limited) return { limited: false as const };
        const used = await trustStatus.used(session.did);
        const today = {
          follow: { used: used.follow, limit: DAILY_LIMITS.follow },
          friend: { used: used.friend, limit: DAILY_LIMITS.friend },
          upload: { used: used.upload, limit: DAILY_LIMITS.upload },
        };
        return {
          limited: true as const,
          reason: standing.reason,
          ...(standing.liftsAt === null ? {} : { liftsAt: standing.liftsAt.toISOString() }),
          waysNeeded: WAYS_TO_LIFT,
          ways,
          today,
        };
      } catch {
        return status(503, problem(503, "trust_unavailable"));
      }
    },
  );
}
