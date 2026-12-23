// Unset's own accounts, by DID, so web and chat can mark them with the official badge. Public; the list is the
// OFFICIAL_ACCOUNTS setting.
import { Elysia, t } from "elysia";
import { authz, type AuthzDeps } from "../../../shared/http/route-guards.ts";
import { ALWAYS, UNTRUSTED_ORIGIN } from "../../../shared/http/problem.ts";
import { closed } from "../../../shared/http/schema.ts";

export type OfficialDeps = AuthzDeps & {
  /** Left out, no account is official. */
  readonly officialAccounts?: readonly string[];
};

const OfficialAccounts = closed({ data: t.Array(t.String()) });

export function plugin({ sessions, authorizer, officialAccounts = [] }: OfficialDeps) {
  return new Elysia({ name: "official" }).use(authz({ sessions, authorizer })).get(
    "/official-accounts",
    {
      public: true,
      response: { 200: OfficialAccounts, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
      detail: {
        summary: "Unset's own accounts",
        description: "The DIDs that carry the official badge, and may use the names kept for Unset's own accounts.",
        tags: ["profile"],
      },
    },
    () => ({ data: [...officialAccounts] }),
  );
}
