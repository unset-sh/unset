// Who may see what on a member's page: the answers `audience-table.check.ts` expects, written from the documents named
// here and not from the code. A rewrite changes the check's setup, never this table. A cell the documents leave open or
// answer in two ways is `open`: it is checked against nothing and waits for a decision.

/** What the lexicon lets a page or a card say (`sh.unset.actor.page`, `visibility`), but for its two older spellings. */
export const LEVELS = ["public", "signed-in", "followers", "friends", "chosen", "only-me"] as const;
export type Level = (typeof LEVELS)[number];

export type Answer = "shown" | "hidden" | "open";
type Row = Readonly<Record<Level, Answer>>;

const row = (...answers: readonly [Answer, Answer, Answer, Answer, Answer, Answer]): Row => {
  const [open, signedIn, followers, friends, chosen, own] = answers;
  return { public: open, "signed-in": signedIn, followers, friends, chosen, "only-me": own };
};

/** Each person holds only the relationship named, unless it says otherwise. */
export const EXPECTED = {
  // apps/api/docs/domains.md, "One save is one commit": the member's own cards are listed whatever their visibility.
  owner: row("shown", "shown", "shown", "shown", "shown", "shown"),
  // page.json: "the account's followers". docs/protocol/spaces.md, behaviour 2: a member space admits who is on its list.
  follower: row("shown", "shown", "shown", "hidden", "hidden", "hidden"),
  // As above for friends. That friends also see what followers see is the decided order of audiences, from public over
  // followers and friends to only me (the audience review of 2026-12-16).
  friend: row("shown", "shown", "shown", "shown", "hidden", "hidden"),
  // page.json: "the people it picked by hand". Whether they also see what followers and friends see is told in two ways:
  // the Help page calls them close friends, the innermost circle; docs/protocol/profile.md keeps `chosen` separate.
  chosen: row("shown", "shown", "open", "open", "shown", "hidden"),
  // Was a follower, a friend and chosen, and the owner blocked them. block.json: "Public records stay public". The Help
  // page: "Blocking hides your pages for followers and friends from them". docs/protocol/profile.md: no grant, close
  // friends included, bypasses a block. Nothing says it of a page for everyone signed in.
  blocked: row("shown", "open", "hidden", "hidden", "hidden", "hidden"),
  // Was all three, and blocked the owner. Decision 0025: a block also ends the member's own follow and friendship.
  // Whether it hides the other's page from the one who blocked is with Alex, and nothing says who takes them off chosen.
  "blocked the owner": row("open", "open", "hidden", "hidden", "open", "hidden"),
  // docs/protocol/spaces.md, behaviour 2: someone removed is refused on their next request.
  "removed follower": row("shown", "shown", "hidden", "hidden", "hidden", "hidden"),
  // apps/api/docs/domains.md, "Visibility levels": decided for each caller. packages/authz: signed in is any member.
  stranger: row("shown", "shown", "hidden", "hidden", "hidden", "hidden"),
  visitor: row("shown", "hidden", "hidden", "hidden", "hidden", "hidden"),
  // Was all three, then deleted their unset account. docs/trust-boundaries.md: erasure ends browser sessions at once, so
  // what is left of theirs reads as a visitor.
  "erased reader": row("shown", "hidden", "hidden", "hidden", "hidden", "hidden"),
} as const satisfies Readonly<Record<string, Row>>;
export type Person = keyof typeof EXPECTED;

/**
 * What a card at `card` on a page at `page` comes to. page.json: "readers show it only to viewers both allow, so the
 * stricter one wins", and "absent means the same as the page" (`same`).
 */
export function expected(person: Person, page: Level, card: Level | "same"): Answer {
  const both = [EXPECTED[person][page], EXPECTED[person][card === "same" ? page : card]];
  if (both.includes("hidden")) return "hidden";
  return both.includes("open") ? "open" : "shown";
}

/** page.json: `owner-only` means the same as `only-me`, absent means public, an unknown value means owner-only. */
export const SPELLINGS: readonly { readonly written: string | undefined; readonly means: Level }[] = [
  { written: "owner-only", means: "only-me" },
  { written: "someone-we-do-not-know", means: "only-me" },
  { written: undefined, means: "public" },
];

/**
 * What no one but the owner is shown while something the answer rests on cannot be read. Decision 0025: "When the table
 * cannot be read, nothing shared with fewer people is shown". Decision 0023: "When the table cannot be read, others get
 * 503". docs/trust-boundaries.md: "While a decision cannot be had, a reader gets an error, never the page".
 */
export const UNREADABLE = {
  "what members ended": ["followers", "friends", "chosen", "only-me"],
  "changes to fewer people": LEVELS,
  "the recorded page level": LEVELS,
  // The answer for a public page is not settled here: the page keeps its level for a day (docs/trust-boundaries.md).
  "the owner's server": ["followers", "friends", "chosen", "only-me"],
  // Only the reader's own follow and friendship are kept there; the owner's lists say who is let in.
  "the reader's server": ["only-me"],
} as const satisfies Readonly<Record<string, readonly Level[]>>;

/** docs/trust-boundaries.md: once the member is erased or their erasure has begun, "no one else sees a card of it". */
export const ERASED_OWNER: Answer = "hidden";
