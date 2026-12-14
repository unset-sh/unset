// Pure audience policy shared by editors and API enforcement; space membership still authorizes actual readers.
export const VISIBILITIES = ["public", "followers", "friends", "chosen", "only-me", "signed-in", "owner-only"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

const OPENNESS: Readonly<Record<Visibility, number>> = {
  public: 5,
  "signed-in": 4,
  followers: 3,
  friends: 2,
  chosen: 1,
  "only-me": 0,
  "owner-only": 0,
};

/** The levels that let someone other than the owner see the page. */
export const SHARED_VISIBILITIES: readonly Visibility[] = VISIBILITIES.filter((level) => OPENNESS[level] > 0);

export const isVisibility = (value: unknown): value is Visibility =>
  typeof value === "string" && (VISIBILITIES as readonly string[]).includes(value);
const closed = (value: unknown): Visibility => (isVisibility(value) ? value : "owner-only");

/** A missing card level inherits its page; otherwise the stricter level wins. Unknown levels are owner-only. */
export function cardVisibility(page: Visibility, card: unknown): Visibility {
  const parent = closed(page);
  if (card === undefined) return parent;
  const own = closed(card);
  return OPENNESS[own] < OPENNESS[parent] ? own : parent;
}

/** Whether changing levels removes some readers. The two owner-only spellings are equivalent. */
export const narrows = (from: Visibility, to: Visibility): boolean => OPENNESS[closed(to)] < OPENNESS[closed(from)];

/** Editor choices cannot be wider than their page. Null inherits the page. */
export const allowedOn = (page: string, card: string | null): boolean =>
  card === null || (isVisibility(card) && OPENNESS[card] <= OPENNESS[closed(page)]);

/** Content a verified audience entitlement includes; this does not establish membership or ownership. */
export const audienceIncludes = (viewer: string, visibility: string): boolean =>
  isVisibility(viewer) && isVisibility(visibility) && OPENNESS[visibility] >= OPENNESS[viewer];
