// The notice for a card only the member can settle, rendered and pressed, with web's own address answering over fetch.
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OwnedCard } from "#lib/card-board/cards.ts";
import { openedDraft } from "./drafts.ts";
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

beforeEach(() => {
  asked = [];
  said = [];
  answer = saved;
  vi.stubGlobal("fetch", async (url: string, init: { body: FormData }) => {
    asked.push({ url, form: Object.fromEntries(init.body) });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (cards: readonly OwnedCard[], versions: readonly OwnedCard[]) =>
  render(UnfinishedNotice, {
    props: {
      drafts: cards.map(openedDraft),
      versions,
      owner: OWNER,
      announce: (message: string) => said.push(message),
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
  expect(asked).toEqual([{ url: "/me/cards/card/visibility", form: { cid, visibility: "friends", keep: "yes" } }]);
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

test("a card for everyone whose deletion didn't finish says so, and never that everyone sees it", () => {
  show([{ ...MINE, visibility: "public" }], []);
  expect(screen.getByText(/such as deleting it, didn't finish/)).toHaveTextContent(
    "unset doesn't show it to everyone.",
  );
  expect(screen.queryByText(/at most/)).toBeNull();
});

test("a card with one version asks for a level, and one still being moved asks for nothing", () => {
  show([MINE], []);
  expect(screen.getByText(/unset\s+shows it to friends at most/)).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
  document.body.replaceChildren();
  show([{ ...MINE, unfinished: "moving" }], []);
  expect(screen.queryByRole("status")).toBeNull();
});
