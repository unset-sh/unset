// Every kind of card the board draws: its name, its icon and what it is for (the add dialog lists them), and the component that draws its body. Sizes and surfaces
// are the board's rules (@unset-sh/card-grid CARD_TYPES). One entry per kind: a kind the rules know and this does not
// fails the type check.

import type { CardKind, CardSize } from "@unset-sh/card-grid";
import type { Component } from "svelte";
import type { CardOf } from "#lib/card-board/cards.ts";
import type { IconName } from "@unset-sh/ui/components/icon/index.js";
import ArticleBody from "./article-body.svelte";
import CodeBody from "./code-body.svelte";
import ContactBody from "./contact-body.svelte";
import EmbedBody from "./embed-body.svelte";
import LinksBody from "./links-body.svelte";
import PicturesBody from "./pictures-body.svelte";
import ProjectsBody from "./projects-body.svelte";
import SkillsBody from "./skills-body.svelte";
import TextBody from "./text-body.svelte";

/**
 * What every body is given: its card, the card's accessible name, its size where the board draws it, and the DID of
 * the profile it is on (`owner`), whose library images alone a body draws.
 */
export type BodyProps<K extends CardKind> = { card: CardOf<K>; label: string; size: CardSize; owner: string };

type Kind<K extends CardKind> = {
  readonly name: string;
  readonly icon: IconName;
  readonly description: string;
  readonly body: Component<BodyProps<K>>;
};

export const CARD_KINDS: { readonly [K in CardKind]: Kind<K> } = {
  text: { name: "Text", icon: "tabler:file-text", description: "Writing, headings and lists", body: TextBody },
  pictures: {
    name: "Pictures",
    icon: "tabler:photo",
    description: "One picture, a mosaic or a carousel",
    body: PicturesBody,
  },
  links: {
    name: "Links",
    icon: "tabler:link",
    description: "Your sites and accounts, with their icons",
    body: LinksBody,
  },
  contact: { name: "Contact", icon: "tabler:mail", description: "Buttons to reach you", body: ContactBody },
  code: { name: "Code", icon: "tabler:code", description: "A snippet with a copy button", body: CodeBody },
  projects: { name: "Projects", icon: "tabler:folder", description: "Repositories, one per cell", body: ProjectsBody },
  skills: { name: "Skills", icon: "tabler:tags", description: "Tags that fold into +N", body: SkillsBody },
  article: { name: "Article", icon: "tabler:news", description: "A post with its cover", body: ArticleBody },
  embed: {
    name: "Embed",
    icon: "tabler:player-play",
    description: "A video, song or pen from another site",
    body: EmbedBody,
  },
};

/** The kinds in the order the add dialog lists them. */
export const KIND_ORDER = [
  "text",
  "pictures",
  "links",
  "contact",
  "code",
  "projects",
  "skills",
  "article",
  "embed",
] as const satisfies readonly CardKind[];

/** The component that draws a card of `kind`. */
export const bodyOf = <K extends CardKind>(kind: K): Component<BodyProps<K>> => CARD_KINDS[kind].body;

/**
 * A card's name, as the board's labels and announcements say it ("Pictures card"). A card the owner's read sends as
 * `unknown` (a kind this version does not know, or one that breaks Unset's rules) is another app's, as far as the
 * member can tell.
 */
export const cardName = (kind: CardKind | "unknown"): string =>
  kind === "unknown" ? "A card from another app" : `${CARD_KINDS[kind].name} card`;

/** Pictures and code are their own surface, so they run to the card's edge (brand's data-bleed). */
export const bleeds = (kind: CardKind): boolean => kind === "pictures" || kind === "code" || kind === "embed";
