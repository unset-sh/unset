// What a page's cards hold, by kind, as the API's public read sends them (GET /users/:actor/profile `cards`). Web never
// reads the lexicon: the API names each card's content by `kind` and leaves out a card it cannot show. Only the fields
// web draws are named, so a field renamed or dropped in the API fails web's type check.

import { CARD_TYPES, type CardKind, type CardRules, type Surface, UNKNOWN_KIND } from "@unset-sh/card-grid";
import type { CardLayout } from "./layout.ts";
import type { Crop as LexiconCrop } from "@unset-sh/lexicons/crop";
import type { SelfLabel } from "#lib/image-library/sensitive.ts";

/** Pictures and code have no filled surface: the API sends a stored filled one as outlined. */
export type FramedSurface = Exclude<Surface, "filled">;

/** Where a crop cuts an image, in parts of 10000 of the stored file's width and height (sh.unset.embed.defs#crop). */
export type Crop = LexiconCrop;

/** One use of a library image, as the API sends it: the library record it names (uri and CID, sent back unchanged), its description and its crop. */
export type ImageUse = {
  readonly image: { readonly uri: string; readonly cid: string };
  readonly alt: string;
  readonly crop?: Crop;
};

/** A name from the reader's own icon set; absent is automatic, from the address. */
export type LinkIconName =
  "website" | "email" | "link" | "bluesky" | "github" | "tangled" | "leaflet" | "mastodon" | "matrix";

export type LinkItem = {
  readonly uri: string;
  readonly label?: string;
  readonly description?: string;
  readonly icon?: LinkIconName;
};

export type ContactButton =
  | {
      readonly type: "link";
      readonly uri: string;
      readonly preset?: "book-call" | "hire" | "subscribe";
      readonly label?: string;
    }
  /** The address as published: the reader checks it before making a mailto link of it. */
  | { readonly type: "email"; readonly address: string; readonly label?: string };

export type ProjectItem = {
  readonly title: string;
  readonly tag?: string;
  readonly description?: string;
  readonly uri?: string;
  /** The project's picture, which the editor keeps as it is. */
  readonly image?: ImageUse;
};

/** A card's body by kind. `show` is absent for the kind's default. */
export type CardBody =
  | {
      readonly kind: "text";
      readonly surface?: Surface;
      readonly text: string;
      /** The pictures the text shows, each with the version its address means. */
      readonly images?: readonly ImageUse[];
    }
  | {
      readonly kind: "pictures";
      readonly surface: FramedSurface;
      readonly images: readonly ImageUse[];
      readonly show?: "one" | "carousel" | "mosaic";
      readonly labels?: readonly SelfLabel[];
    }
  | {
      readonly kind: "links";
      readonly surface?: Surface;
      readonly title?: string;
      readonly show?: "list" | "icons";
      readonly items: readonly LinkItem[];
    }
  | {
      readonly kind: "contact";
      readonly surface?: Surface;
      readonly heading?: string;
      readonly text?: string;
      readonly buttons: readonly ContactButton[];
    }
  | {
      readonly kind: "code";
      readonly surface: FramedSurface;
      readonly fileName?: string;
      readonly language?: string;
      readonly text: string;
    }
  | {
      readonly kind: "projects";
      readonly surface?: Surface;
      readonly title?: string;
      readonly show?: "full" | "titles";
      readonly items: readonly ProjectItem[];
      readonly labels?: readonly SelfLabel[];
    }
  | { readonly kind: "skills"; readonly surface?: Surface; readonly items: readonly string[] }
  | {
      readonly kind: "article";
      readonly surface?: Surface;
      readonly uri: string;
      readonly title: string;
      readonly description?: string;
      readonly cover?: ImageUse;
      readonly publishedAt?: string;
      /** The card's self-labels: what its pictures show that a viewer may want blurred or hidden. */
      readonly labels?: readonly SelfLabel[];
    }
  | { readonly kind: "embed"; readonly surface: FramedSurface; readonly uri: string; readonly title?: string };

/**
 * One card on a page, with its place on the grid when it has one. To bookmark it: a public card's record key, or the
 * address of one shared with followers, friends or chosen people.
 */
export type PublicCard = CardBody & {
  readonly layout?: CardLayout;
  readonly rkey?: string;
  readonly address?: string;
};

/** The card of one kind. */
export type CardOf<K extends CardKind> = Extract<PublicCard, { readonly kind: K }>;

/** Every kind the board's rules know has a body here, and no other: a kind added to one fails until the other has it. */
type SameKinds<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameKinds: SameKinds<PublicCard["kind"], CardKind> = true;
void sameKinds;

/** The surface a card is drawn with: absent is filled. */
export const surfaceOf = (card: { readonly surface?: Surface }): Surface => card.surface ?? "filled";

/** A card the owner's read lists without a body: a kind this version does not know, or one that breaks unset's rules. The owner can move, resize and delete it. */
export type UnknownBody = { readonly kind: "unknown"; readonly surface?: Surface };

/** One card as the owner's editor reads it: its body (or unknown), record key, the CID a save swaps on, and its place. It may be empty, so the owner can fill or delete it. */
export type OwnedBody = CardBody | UnknownBody;

export type OwnedCard = OwnedBody & {
  readonly rkey: string;
  readonly cid: string;
  readonly layout?: CardLayout;
  /** The card's own level; absent follows the page. A card that is not public is kept in the member's space. */
  readonly visibility?: "public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only";
  /** A change to fewer people, already in effect: still being written, or waiting for the member's choice. */
  readonly unfinished?: "moving" | "conflict";
  /** That change is a deletion: still tried (`moving`), or refused (`conflict`). */
  readonly deleting?: true;
  /** The choice is about a version that is back, as the member's server was put back to an earlier state. */
  readonly putBack?: true;
};

/** Whether `kind` is one the owner's read may send: a kind the board knows, or "unknown". */
export const isOwnedKind = (kind: unknown): kind is OwnedCard["kind"] =>
  kind === "unknown" || Object.hasOwn(CARD_TYPES, kind as string);

/** The limits of a card of `kind` (@unset-sh/card-grid): its kind's, or the loosest for one this version does not know. */
export const rulesOfKind = (kind: OwnedCard["kind"]): CardRules =>
  kind === "unknown" ? UNKNOWN_KIND : CARD_TYPES[kind];
