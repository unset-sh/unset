// The rule for which public version of a page or card counts after a repo was put back (narrowing.ts `isCurrent`), a test
// for each line of the table in docs/domains.md.
import { describe, expect, test } from "bun:test";
import type { FoundVersion, Narrowing } from "./narrowing.ts";
import { BEHIND, isCurrent } from "./narrowing.ts";

const CARD = "card";
/** Revisions, in order. */
const [EARLY, AT, LATE] = ["3a", "3b", "3c"] as const;
const row = (card: string, more: Partial<Narrowing> = {}): Narrowing => ({
  card,
  level: "only-me",
  ownLevel: null,
  withPage: false,
  version: "v",
  state: "finished",
  sourceCid: null,
  rev: AT,
  ...more,
});
const had = (since: string | null, live = false): FoundVersion => ({ cid: "this", indexed: { since, live } });
/** Read from the PDS at `head`, while the index has come as far as `reached`. */
const read = (head: string | undefined, reached: string | null = EARLY, newest: string = AT): FoundVersion => ({
  cid: "this",
  head,
  known: { newest, reached },
});
const counts = (changes: readonly Narrowing[], found: FoundVersion) => isCurrent(changes, CARD, found);

describe("a public version", () => {
  test("of what nothing here says anything about counts, however it was found", () => {
    for (const found of [had(LATE), had(null), read(AT), { cid: "this" }]) expect(counts([], found)).toBe(true);
    // Nor does what another card was.
    expect(counts([row("other")], had(LATE))).toBe(true);
  });

  test("read from a repo behind what is known here never counts", () => {
    const opened = row(CARD, { sourceCid: "this" });
    for (const changes of [[], [opened], [row(BEHIND)]])
      for (const head of [EARLY, undefined]) expect(counts(changes, read(head))).toBe(false);
  });

  test("of what was closed or deleted here counts only once it is seen written after that", () => {
    const closed = [row(CARD)];
    expect(counts(closed, had(LATE, true))).toBe(true);
    for (const found of [had(LATE), had(EARLY), had(AT, true), had(EARLY, true), had(null), read(LATE)])
      expect(counts(closed, found)).toBe(false);
    // Without a revision nobody can say what is later.
    expect(counts([row(CARD, { rev: null })], had(LATE, true))).toBe(false);
  });

  test("that the member opened here counts while it has been there without a break", () => {
    const opened = [row(CARD, { sourceCid: "this" })];
    for (const found of [had(EARLY), had(AT), had(LATE, true), read(LATE), read(LATE, AT), read(LATE, null)])
      expect(counts(opened, found)).toBe(true);
    // Gone and back, or gone by what the index has come to since.
    for (const found of [had(LATE), had(null), read(LATE, LATE)]) expect(counts(opened, found)).toBe(false);
    const other = [row(CARD, { sourceCid: "another" })];
    for (const found of [had(EARLY), read(LATE)]) expect(counts(other, found)).toBe(false);
  });

  test("in a repo that was seen behind counts when it was there by then, or is seen written after", () => {
    const behind = [row(BEHIND)];
    for (const found of [had(EARLY), had(AT), had(LATE, true)]) expect(counts(behind, found)).toBe(true);
    for (const found of [had(LATE), had(null), read(LATE)]) expect(counts(behind, found)).toBe(false);
    // What the member did with the card itself says more.
    expect(counts([row(CARD), ...behind], had(EARLY))).toBe(false);
  });
});
