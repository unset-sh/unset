// Who may read and write a community tab's space, as its org.atgrp.policy says it when unset makes the space. unset never
// writes the policy again: a community's admins change it with any app that manages groups, and com.atproto.space.updateSpace
// replaces the whole policy with no condition on the one before, so a second write could undo what they just closed.
import { JOIN_FORM_COLLECTION } from "../../../modules/communities/join-form.ts";
import type { CommunityTab } from "../../../modules/communities/contracts.ts";
import { EDITOR_ROLE, readersOf } from "../../../modules/communities/tabs.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import { PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { TAB_SPACE_TYPE } from "./tabs.ts";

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
