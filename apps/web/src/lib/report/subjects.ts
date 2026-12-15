// What on a card can be reported, each by its at:// address: the card itself when it is a record in the owner's repo,
// and each picture it shows (its library image record).
import type { PublicCard } from "../card-board/cards.ts";

export type ReportItem = { readonly label: string; readonly uri: string };

/** The report form's address for `uri`, coming back to `from` (a path on this site) once sent. */
export const reportHref = (uri: string, from: string) =>
  `/report?${new URLSearchParams({ subject: uri, from }).toString()}`;

export function reportItems(card: PublicCard, owner: string): readonly ReportItem[] {
  const items: ReportItem[] = [];
  if (card.rkey !== undefined)
    items.push({ label: "Report this card", uri: `at://${owner}/sh.unset.card/${card.rkey}` });
  const pictures = card.kind === "pictures" ? card.images : [];
  pictures.forEach((use, index) =>
    items.push({
      label: pictures.length === 1 ? "Report the picture" : `Report picture ${index + 1}`,
      uri: use.image.uri,
    }),
  );
  return items;
}
