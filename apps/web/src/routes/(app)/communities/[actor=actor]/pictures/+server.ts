// GET /communities/<actor>/pictures?tab=public|members|admins: the community card editor's "From this community" chooser
// (lib/image-library/library-picker.svelte). Lists the tab's pictures as JSON for an admin the group host
// lets edit it, each drawn through /images with the community's DID. The browser never calls backend.
import { COMMUNITY_TABS, editedTab } from "#lib/community-tabs.ts";
import { services } from "#lib/server/compose.ts";
import { asRefusal, plainRefusal as refused } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, url, locals }) => {
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const asked = editedTab(url.searchParams);
  const tab = COMMUNITY_TABS.find((each) => each === asked);
  if (tab === undefined) return refused("community.changed");
  const read = await services()
    .accounts.communityTabPictures(member.token, params.actor, tab, locals.deadline)
    .catch(asRefusal);
  if (!read.ok) return refused(read.code);
  const pictures = read.pictures.map(({ rkey, cid, width, height }) => ({
    file: `${rkey}/${cid}`,
    rkey,
    cid,
    width,
    height,
    private: false,
  }));
  return Response.json({ did: read.did, pictures }, { headers: { "cache-control": "private, no-store" } });
};
