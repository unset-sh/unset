import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";
vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/me/@ada.unset.test"), params: { actor: "ada.unset.test" } },
}));

type Props = Parameters<typeof Page>[1];
const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.unset.test" };
const data = {
  profile,
  name: "Ada",
  cards: null,
  publicCards: [],
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: "public",
  style: null,
};

test("cards that failed to load show the problem with Try again, never an empty editor", () => {
  const failed = render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your page's cards couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/me/@ada.unset.test");
  expect(failed.container.querySelector('form[action^="?/save"]')).not.toBeInTheDocument();
  failed.unmount();
  const loaded = render(Page, { props: { data: { ...data, cards: [] }, form: null } as unknown as Props });
  expect(loaded.container.querySelector('form[action^="?/save"]')).toBeInTheDocument();
  expect(screen.queryByText(/couldn't be loaded/)).not.toBeInTheDocument();
});

test("a sign-in that may not read the private cards says so and offers a new one, never an editor without them", () => {
  const view = render(Page, { props: { data: { ...data, signInAgain: true }, form: null } as unknown as Props });
  expect(screen.getByText("Sign in again to edit your page")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
  expect(view.container.querySelector('form[action^="?/save"]')).not.toBeInTheDocument();
});

test("a page whose audience could not be read says so, and is not taken for a public one", () => {
  const unread = render(Page, {
    props: { data: { ...data, cards: [], pageLevel: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText(/Who sees your page could not be read right now/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Share/ })).not.toBeInTheDocument();
  unread.unmount();
  render(Page, { props: { data: { ...data, cards: [] }, form: null } as unknown as Props });
  expect(screen.queryByText(/could not be read/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Share/ })).toBeInTheDocument();
});

test("a page that failed to load says so with Try again", () => {
  render(Page, {
    props: { data: { ...data, profile: null, name: "" }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your page couldn't be loaded")).toBeInTheDocument();
});

test("cards not saved on one member's page are not in the editor of another's, signed in here since", async () => {
  const page = (did: string, handle: string, text: string) => ({
    data: {
      ...data,
      profile: { did, handle },
      cards: [{ kind: "text", text, rkey: "3jzfcijpj2z2a", cid: `cid-${handle}` }],
    },
    form: null,
  });
  const view = render(Page, { props: page(profile.did, profile.handle, "Ada's.") as unknown as Props });
  await fireEvent.keyDown(document.body, { key: "n" });
  await fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /^Skills/ }));
  await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
  await view.rerender(page("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", "bea.unset.test", "Bea's.") as never);
  expect(screen.getAllByRole("article")).toHaveLength(1);
});
