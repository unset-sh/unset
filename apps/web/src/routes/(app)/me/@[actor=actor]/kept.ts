// The editor page to draw: the page just loaded, or, when a read fails after the editor opened (the reload after a
// save), the last one that loaded, so the editor and its drafts stay. A first load that fails draws nothing.
type Page = { profile: unknown; cards: unknown; asPublic: boolean };
type Loaded<T extends Page> = T & { profile: NonNullable<T["profile"]>; cards: NonNullable<T["cards"]> };

export function keepLoaded<T extends Page>(): (page: T) => Loaded<T> | null {
  let last: Loaded<T> | null = null;
  return (page) => {
    if (page.profile !== null && page.cards !== null) return (last = page as Loaded<T>);
    return !page.asPublic && last !== null && !last.asPublic ? last : null;
  };
}
