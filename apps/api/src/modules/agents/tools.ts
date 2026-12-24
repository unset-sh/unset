// The tools Unset's MCP server offers. A tool reads for the member who allowed the agent and never for anyone else.
import { audienceIncludes } from "@unset-sh/authz/visibility";
import { placedAlone, presentCards } from "../../shared/documents/public-page.ts";
import type { PublicProfilesPort } from "../profile/contracts.ts";
import type { AgentTool } from "./contracts.ts";

export type AgentToolDeps = { readonly publicProfiles: Pick<PublicProfilesPort, "read"> };

const handleOf = ({ handle }: { readonly handle?: string }) => (handle === undefined ? {} : { handle });

export function agentTools({ publicProfiles }: AgentToolDeps): readonly AgentTool[] {
  return [
    {
      name: "profile_read",
      title: "Read your public profile",
      description:
        "Your Unset profile and page as anyone on the web sees them: name, handle, description, avatar and the " +
        "public cards. Cards for signed-in members, followers, friends or only you are left out, and a page that is " +
        "not public answers with no cards and `restricted`.",
      scope: "profile.read",
      // What a signed-out visitor reads, by the rule the page's "Preview as: public" follows (modules/profile).
      async run(member) {
        const result = await publicProfiles.read(member);
        if (!result.ok) {
          if (result.reason === "no_records") {
            return { ok: true, value: { did: result.did, ...handleOf(result), cards: [] } };
          }
          return { ok: false, message: result.reason === "not_found" ? "No profile yet." : "Try again later." };
        }
        const { profile, visibility } = result;
        const shown = {
          did: profile.did,
          ...handleOf(profile),
          ...(profile.displayName === undefined ? {} : { displayName: profile.displayName }),
          ...(profile.description === undefined ? {} : { description: profile.description }),
          ...(profile.avatar === undefined ? {} : { avatar: profile.avatar }),
        };
        if (!audienceIncludes("public", visibility))
          return { ok: true, value: { ...shown, cards: [], restricted: true } };
        return { ok: true, value: { ...shown, cards: presentCards(placedAlone(result.cards)) } };
      },
    },
  ];
}
