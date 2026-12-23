// Who may read and write a community tab's space, as its org.atgrp.policy says it: the one unset makes a tab with, and
// the one change unset makes to it later. A community's admins may change it with any app that manages groups, and what
// they changed stays: a save never puts the first policy back.
import { JOIN_FORM_COLLECTION } from "../../../modules/communities/join-form.ts";
import type { CommunityTab } from "../../../modules/communities/contracts.ts";
import { EDITOR_ROLE, readersOf } from "../../../modules/communities/tabs.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import { PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { xrpc } from "../pds/space-client.ts";
import type { GroupSession } from "./as-group.ts";
import { TAB_SPACE_TYPE, tabSpace } from "./tabs.ts";

type Tab = CommunityTab["tab"];

const collectionsOf = (tab: Tab) => [
  PAGE_COLLECTION,
  CARD_COLLECTION,
  IMAGE_COLLECTION,
  ...(tab === "public" ? [JOIN_FORM_COLLECTION] : []),
];
const ACTIONS = ["create", "update", "delete"];

/** The permission to write `collections` on `tab` as the group. */
const edits = (group: Did, tab: Tab, collections: readonly string[]) =>
  [
    `space:${TAB_SPACE_TYPE}?authority=${group}&skey=${tab}`,
    ...collections.map((collection) => `collection=${collection}`),
    ...ACTIONS.map((action) => `action=${action}`),
  ].join("&");

/**
 * Who reads a tab and who writes it as the group: anyone on Public, else the tab's role and every role above it
 * (modules/communities/tabs.ts). The editor role writes the page, its cards and their pictures, and on Public the
 * join form. The permission names the group itself; the host checks the editor holds what it gives
 * (group_spaces.rs `escalates`).
 */
export const tabPolicy = (group: Did, tab: Tab) => {
  const readers = tab === "public" ? [EDITOR_ROLE] : readersOf(tab);
  return {
    $type: "org.atgrp.policy",
    publicRead: tab === "public",
    grants: readers.map((role) =>
      role === EDITOR_ROLE
        ? { role, read: true, permissions: [edits(group, tab, collectionsOf(tab))] }
        : { role, read: true },
    ),
  };
};

/** The permissions unset made tabs with before: every list of collections that was once the whole of `collectionsOf`. */
const earlierEdits = (group: Did, tab: Tab): readonly string[] =>
  collectionsOf(tab)
    .map((_, index, all) => all.slice(0, index))
    .filter((collections) => collections.includes(CARD_COLLECTION))
    .map((collections) => edits(group, tab, collections));

/**
 * The tab's policy as it is now, with the editor role's writes, when they are those unset once gave, brought up to what a
 * tab holds today. Who reads it, and every other grant, stay as they are. Undefined when the writes are not unset's to
 * widen: an admin took them away or drew them up differently.
 */
export async function widerPolicy(
  session: GroupSession,
  group: Did,
  tab: Tab,
): Promise<Readonly<Record<string, unknown>> | undefined> {
  const { policy } = await xrpc(session, "com.atproto.space.getSpace", { query: { space: tabSpace(group, tab) } });
  const { $type, grants } = (policy ?? {}) as { readonly $type?: unknown; readonly grants?: unknown };
  if ($type !== "org.atgrp.policy" || !Array.isArray(grants)) return undefined;
  const earlier = earlierEdits(group, tab);
  let widened = false;
  const next = (grants as unknown[]).map((grant) => {
    const { role, permissions } = (grant ?? {}) as { readonly role?: unknown; readonly permissions?: unknown };
    if (role !== EDITOR_ROLE || !Array.isArray(permissions)) return grant;
    return {
      ...(grant as object),
      permissions: (permissions as unknown[]).map((permission) => {
        if (!earlier.includes(permission as string)) return permission;
        widened = true;
        return edits(group, tab, collectionsOf(tab));
      }),
    };
  });
  return widened ? { ...(policy as object), grants: next } : undefined;
}
