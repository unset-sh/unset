// What a page's cards hold, by kind, as the API's public read sends them (GET /users/:actor/profile `cards`; apps/api
// src/modules/profile/model.ts `PublicCard`). Web never reads the lexicon: the API names each card's content by `kind`,
// keeps only http(s) addresses, and leaves out a card it cannot show. Only the fields web draws are named here; the
// backend adapter returns the API's own type into this one, so a field renamed or dropped there fails web's type check.

import type { CardKind, Surface } from "@unset-sh/card-grid";
import type { CardLayout } from "./layout.ts";

/** Pictures and code have no filled surface: the API sends a stored filled one as outlined. */
export type FramedSurface = Exclude<Surface, "filled">;

/** One use of a library image. There is no address to draw it from yet, only its description. */
export type ImageUse = { readonly alt: string };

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
};

/** A card's body by kind. `show` is absent for the kind's default. */
export type CardBody =
  | { readonly kind: "text"; readonly surface?: Surface; readonly text: string }
  | {
      readonly kind: "pictures";
      readonly surface: FramedSurface;
      readonly images: readonly ImageUse[];
      readonly show?: "one" | "carousel" | "mosaic";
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
    };

/** One card on a public page, with its place on the page's grid when it has one. */
export type PublicCard = CardBody & { readonly layout?: CardLayout };

/** The card of one kind. */
export type CardOf<K extends CardKind> = Extract<PublicCard, { readonly kind: K }>;

/** Every kind the board's rules know has a body here, and no other: a kind added to one fails until the other has it. */
type SameKinds<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameKinds: SameKinds<PublicCard["kind"], CardKind> = true;
void sameKinds;

/** The surface a card is drawn with: absent is filled. */
export const surfaceOf = (card: PublicCard): Surface => card.surface ?? "filled";
