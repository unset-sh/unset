// The records the index may hold: the types a member writes to their public repo for anyone to read. Every other
// sh.unset type belongs in a space (packages/lexicons/lexicons/sh/unset/space). One of those that an app publishes by
// mistake, such as whom a member blocks, is not copied here.
import { sh } from "@unset-sh/lexicons";

type Lexicon = { readonly $nsid: string; $safeParse(value: unknown): { readonly success: boolean } };

const { actor, card, declaration, embed, gallery, graph } = sh.unset;
const lexicons: readonly Lexicon[] = [
  actor.profile,
  actor.page,
  actor.style,
  card,
  declaration,
  embed.image,
  gallery,
  // Copies of the ones in the private space, for a member who shows them to everyone (modules/graph/publish.ts).
  graph.follow,
  graph.friend,
];

/** The lexicon of each public record type, by its collection. */
export const PUBLIC_RECORDS: ReadonlyMap<string, Lexicon> = new Map(
  lexicons.map((lexicon) => [lexicon.$nsid, lexicon]),
);
