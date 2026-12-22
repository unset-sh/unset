// Taking one item off a card on the real editor page, from the item's own form: a phone has no right-click to reach the
// item's menu.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/me/@ada.unset.test"), params: { actor: "ada.unset.test" }, route: {} },
}));

type Props = Parameters<typeof Page>[1];
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const dataWith = (card: object) => ({
  profile: { did: DID, handle: "ada.unset.test" },
  name: "Ada",
  cards: [{ rkey: "3jzfcijpj2z2a", cid: CID, ...card }],
  publicCards: [],
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: "public",
  style: null,
});
const picturesOf = (names: readonly string[]) => ({
  kind: "pictures",
  images: names.map((alt, at) => ({
    image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2${at + 2}`, cid: CID },
    alt,
  })),
});
const opened = (card: object) => render(Page, { props: { data: dataWith(card), form: null } as unknown as Props });
const tile = (name: RegExp) => screen.findByRole("button", { name });
async function removeShown(name: RegExp) {
  await fireEvent.click(await tile(name));
  const form = await screen.findByRole("dialog", { name: "Edit picture" });
  await fireEvent.click(within(form).getByRole("button", { name: "Remove picture" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

test("a picture's form takes that picture alone off the card, and Undo brings it back", async () => {
  opened(picturesOf(["Mug", "Bowl", "Stall"]));
  await fireEvent.click(screen.getByRole("button", { name: "Next picture" }));
  await removeShown(/^Edit picture 2 of 3: Bowl$/);
  const next = await tile(/^Edit picture 2 of 2: Stall$/);
  await waitFor(() => expect(next).toHaveFocus());
  await screen.findByText("Picture removed. Not saved yet.");
  await fireEvent.click(screen.getByRole("button", { name: "Next picture" }));
  await tile(/^Edit picture 1 of 2: Mug$/);
  await fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
  await tile(/ of 3: /);
});

test("removing the only picture keeps the card, empty, with focus on it", async () => {
  opened(picturesOf(["Mug"]));
  await removeShown(/^Edit picture 1 of 1: Mug$/);
  expect(screen.getByText("No pictures yet.")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("article")).toHaveFocus());
});

const uri = "https://example.com/";
test.each([
  ["link", { kind: "links", items: ["One", "Two"].map((label) => ({ uri, label })) }],
  ["button", { kind: "contact", text: "Say hello", buttons: ["One", "Two"].map((label) => ({ uri, label })) }],
  ["skill", { kind: "skills", items: ["One", "Two"] }],
  ["project", { kind: "projects", items: ["One", "Two"].map((title) => ({ title })) }],
])("a %s's form takes it off the card and leaves the other", async (item, card) => {
  opened(card);
  await fireEvent.click(await tile(/One/));
  const form = await screen.findByRole("dialog", { name: `Edit ${item}` });
  await fireEvent.click(within(form).getByRole("button", { name: `Remove ${item}` }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /One/ })).toBeNull());
  const left = await tile(/Two/);
  await waitFor(() => expect(left).toHaveFocus());
  await fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
  await tile(/One/);
});
