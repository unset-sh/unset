// The notice for a card only the member can settle, rendered and pressed, with web's own address answering over fetch.
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OwnedCard } from "#lib/card-board/cards.ts";
import { naming } from "#lib/shell/opened-for.ts";
import { type Draft, openedDraft } from "./drafts.ts";
import UnfinishedNotice from "./unfinished-notice.svelte";

const navigation = vi.hoisted(() => ({ refreshAll: vi.fn(() => Promise.resolve()) }));
vi.mock("$app/navigation", () => navigation);
vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/me/@ada.example.com"), data: {} } }));

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const MINE: OwnedCard = {
  kind: "text",
  text: "Mine",
  rkey: "card",
  cid: "bafymine",
  visibility: "friends",
  unfinished: "conflict",
};
const THEIRS: OwnedCard = { kind: "text", text: "Theirs", rkey: "card", cid: "bafytheirs" };

/** What was asked of the card's address, and what it answers. */
let asked: { url: string; form: Record<string, unknown> }[] = [];
const saved = () => Response.json({ cid: "bafykept", visibility: "friends" });
let answer = saved;
let said: string[] = [];
/** What the editor was given to keep of pictures left public. */
let left: object[] = [];
let deleted: string[] = [];

beforeEach(() => {
  asked = [];
  said = [];
  left = [];
  deleted = [];
  answer = saved;
  vi.stubGlobal("fetch", async (url: string, init: { body: FormData }) => {
    asked.push({ url, form: Object.fromEntries(init.body) });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (
  cards: readonly OwnedCard[],
  versions: readonly OwnedCard[],
  picturesPublic = false,
  picturesStay?: "listed" | "unlisted" | "both",
  picturesRetried = false,
) =>
  render(UnfinishedNotice, {
    props: {
      drafts: cards.map(openedDraft),
      versions,
      picturesPublic,
      picturesStay,
      picturesRetried,
      owner: OWNER,
      member: OWNER,
      announce: (message: string) => said.push(message),
      onleft: (answer: object) => left.push(answer),
      ondelete: (draft: Draft) => deleted.push(draft.rkey),
    },
  });

test.each([
  ["Keep the one on your page", "bafymine"],
  ["Keep this one", "bafytheirs"],
])("%s keeps that version at the card's own level", async (button, cid) => {
  show([MINE], [THEIRS]);
  expect(screen.getByText("Theirs")).toBeInTheDocument();
  await fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(said).toEqual(["Text card: seen by friends. Saved."]));
  const url = naming("/me/cards/card/visibility", OWNER);
  expect(asked).toEqual([{ url, form: { cid, visibility: "friends", keep: "yes" } }]);
});

test("a card opened to more people whose copies are late says it is saved, and when they get it", async () => {
  answer = () => Response.json({ cid: "bafykept", visibility: "friends", late: true });
  show([MINE], [THEIRS]);
  await fireEvent.click(screen.getByRole("button", { name: "Keep this one" }));
  await waitFor(() =>
    expect(said).toEqual(["Text card: seen by friends. Saved. It may take a little longer to reach them."]),
  );
});

test("a choice that was not saved says so, and can be made again", async () => {
  answer = () => new Response("profile.pds_unavailable", { status: 503 });
  show([MINE], [THEIRS]);
  await fireEvent.click(screen.getByRole("button", { name: "Keep this one" }));
  await waitFor(() => expect(said).toHaveLength(1));
  expect(said[0]).not.toContain("Saved");
  await waitFor(() => expect(screen.getByRole("button", { name: "Keep this one" })).toBeEnabled());
});

test("a card for everyone that another app opened again never says that everyone sees it", () => {
  show([{ ...MINE, visibility: "public" }], []);
  expect(screen.getByText(/opened to more people outside unset/)).toHaveTextContent(
    "unset doesn't show it to everyone.",
  );
  expect(screen.queryByText(/at most/)).toBeNull();
});

test("a card whose deletion is still tried says it is hidden and not deleted, and can be shown again", async () => {
  show([{ ...MINE, unfinished: "moving", deleting: true }], []);
  expect(screen.getByText("Text card: not deleted yet")).toBeInTheDocument();
  expect(screen.getByText(/unset shows it to nobody else/)).toHaveTextContent("unset keeps trying");
  expect(screen.queryByRole("button", { name: "Delete it again" })).toBeNull();
  await fireEvent.click(screen.getByRole("button", { name: "Show it again" }));
  await waitFor(() => expect(said).toEqual(["Text card: seen by friends. Saved."]));
  expect(asked).toEqual([
    { url: naming("/me/cards/card/visibility", OWNER), form: { cid: "bafymine", visibility: "friends", keep: "yes" } },
  ]);
});

test("a card whose deletion was refused can be deleted again or shown again", async () => {
  show([{ ...MINE, deleting: true }], []);
  expect(screen.getByText(/unset shows it to nobody else/)).toHaveTextContent("unset stopped trying");
  expect(screen.getByRole("button", { name: "Show it again" })).toBeEnabled();
  await fireEvent.click(screen.getByRole("button", { name: "Delete it again" }));
  expect(deleted).toEqual(["card"]);
});

test("a card with one version asks for a level", () => {
  show([MINE], []);
  expect(screen.getByText(/unset\s+shows it to friends at most/)).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});

const MOVING = "unset is still moving it, and others may see it until then.";
const levels = [
  ["only-me", "Text card: not only me yet"],
  ["friends", "Text card: not only friends yet"],
  ["chosen", "Text card: not only close friends yet"],
  // Held to the page's level, which is narrower than the card's own.
  ["public", "Text card: not only your page's audience yet"],
  [undefined, "Text card: not only your page's audience yet"],
] as const;

test.each(levels)(
  "a card still being moved (%s) says who may see it, asks for nothing, and ends",
  (visibility, title) => {
    const { visibility: _, ...card } = MINE;
    const moving = { ...card, ...(visibility === undefined ? {} : { visibility }), unfinished: "moving" as const };
    show([moving], []);
    expect(screen.getByRole("status")).toHaveTextContent(`${title} ${MOVING}`);
    expect(screen.queryByRole("button")).toBeNull();
    document.body.replaceChildren();
    const { unfinished: _done, ...done } = moving;
    show([done], []);
    expect(screen.queryByRole("status")).toBeNull();
  },
);

test.each(levels)(
  "a change to %s that is not over is never announced as saved or seen by them",
  async (visibility, title) => {
    answer = () => Response.json({ cid: "bafykept", ...(visibility ? { visibility } : {}), unfinished: "moving" });
    const { visibility: _, ...card } = MINE;
    show([{ ...card, ...(visibility === undefined ? {} : { visibility }) }], [THEIRS]);
    await fireEvent.click(screen.getByRole("button", { name: "Keep this one" }));
    await waitFor(() => expect(said).toEqual([`${title}. ${MOVING}`]));
  },
);

test("a change that is not over says so of the pictures too", async () => {
  answer = () => Response.json({ cid: "bafykept", visibility: "only-me", unfinished: "moving", picturesPublic: true });
  show([{ ...MINE, visibility: "only-me" }], [THEIRS]);
  await fireEvent.click(screen.getByRole("button", { name: "Keep this one" }));
  await waitFor(() => expect(said).toEqual([`Text card: not only me yet. ${MOVING} ${PICTURES_LEFT}`]));
});

test("two versions are said to be kept from others by unset, not to be unseen", () => {
  show([MINE], [THEIRS]);
  expect(screen.getByText(/It changed while/)).toHaveTextContent(
    "unset shows it only to you until you choose one, but others may still see the other version outside unset. The one you don't choose is deleted.",
  );
  expect(screen.queryByText(/Only you see it/)).toBeNull();
});

const PICTURES_LEFT =
  "Some of your pictures can still be opened outside unset, though unset finds no public card that shows them. unset makes them private as soon as it can.";

test("pictures that are still public without a card are said to be, and nothing is said otherwise", () => {
  show([], [], true);
  expect(screen.getByRole("status")).toHaveTextContent(PICTURES_LEFT);
  document.body.replaceChildren();
  show([], []);
  expect(screen.queryByRole("status")).toBeNull();
});

test("a card made private while a picture of it is still public never says that only the member sees it", async () => {
  answer = () => Response.json({ cid: "bafykept", visibility: "only-me", picturesPublic: true });
  show([{ ...MINE, visibility: "only-me" }], [THEIRS]);
  await fireEvent.click(screen.getByRole("button", { name: "Keep this one" }));
  await waitFor(() => expect(said).toEqual([`Text card: set to only me. Saved. ${PICTURES_LEFT}`]));
  // The page is read again, so that the notice shows.
  await waitFor(() => expect(navigation.refreshAll).toHaveBeenCalled());
});

test("a server put back to an earlier state is told once, with the choice at each card", () => {
  const back: OwnedCard = { ...MINE, visibility: "public", putBack: true };
  show([back, { ...back, rkey: "other" }], []);
  expect(screen.getAllByText("Your server seems to have gone back to an earlier state")).toHaveLength(1);
  expect(
    screen.getByText("Some things you had closed may be there again. We keep them hidden here until you choose."),
  ).toBeInTheDocument();
  const cards = screen.getAllByText(/You had closed or deleted it, and it is on your server again/);
  expect(cards).toHaveLength(2);
  expect(screen.queryByText(/another app|outside unset/)).toBeNull();
});

const PICTURES_STAY =
  "Some pictures that another app added to your account stay public. They are larger than unset can move, or in a form it can't read, so anyone can still open them outside unset, though unset finds no public card that shows them.";

test.each([
  ["listed", "you can delete them in Your pictures."],
  ["unlisted", "you can delete them with the app that added them."],
  ["both", "you can delete some of them in Your pictures, and the others with the app that added them."],
] as const)("pictures unset cannot make private are said to stay, why, and where to delete them: %s", (where, how) => {
  const { unmount } = show([], [], false, where);
  const says = (text: string) =>
    expect(screen.getByRole("status")).toHaveTextContent(`Some pictures stay public ${PICTURES_STAY} ${text} ${how}`);
  says("If you don't want that,");
  unmount();
  // The last try could not read one of them: only what is known is said, neither why nor who added it.
  show([], [], false, where, true);
  expect(screen.getByRole("status")).toHaveTextContent(
    `Some pictures are still public Some of your pictures are still public, though unset finds no public card that shows them. The last time unset could read them, it couldn't move them. We'll keep trying. If you don't want to wait, ${how}`,
  );
});

test("pictures that stay are told apart from those still being made private", () => {
  show([], [], true, "listed");
  expect(screen.getAllByRole("status").map((each) => each.textContent)).toEqual([
    expect.stringContaining(PICTURES_LEFT),
    expect.stringContaining(PICTURES_STAY),
  ]);
});

test("a card made private whose picture stays public says so at once", async () => {
  answer = () => Response.json({ cid: "bafykept", visibility: "only-me", picturesStay: "unlisted" });
  show([{ ...MINE, visibility: "only-me" }], [THEIRS]);
  await fireEvent.click(screen.getByRole("button", { name: "Keep this one" }));
  await waitFor(() =>
    expect(said).toEqual([
      `Text card: set to only me. Saved. ${PICTURES_STAY} If you don't want that, you can delete them with the app that added them.`,
    ]),
  );
  expect(left).toMatchObject([{ picturesStay: "unlisted" }]);
});
