import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/explore?q=ada&page=2") } }));

type Props = Parameters<typeof Page>[1];

test("a search that failed to load says so with Try again, never 'No one found'", () => {
  const data = { query: "ada", page: 2, next: null, people: null, signedIn: true };
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your search couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/explore?q=ada&page=2");
  expect(screen.queryByText(/No one found/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Previous page/)).not.toBeInTheDocument();
});

test("new members that failed to load say so with Try again, and the people list still shows", () => {
  const person = { did: "did:plc:ada", handle: "ada.example.com", displayName: "Ada" };
  const data = { query: "", page: 1, next: null, people: [person], signedIn: false, newMembers: null };
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("New members couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByText("@ada.example.com")).toBeInTheDocument();
});

test("someone whose handle can't be checked now is linked by DID, under the last one known", () => {
  const people = [
    { did: "did:plc:ada", lastHandle: "ada.example.com", displayName: "Ada" },
    { did: "did:plc:bob", lastHandle: "bob.example.com" },
  ];
  const data = { query: "", page: 1, next: null, people, signedIn: false, newMembers: [] };
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByRole("link", { name: /@ada\.example\.com/ })).toHaveAttribute("href", "/@did:plc:ada");
  expect(screen.getByRole("link", { name: /@bob\.example\.com/ })).toHaveAttribute("href", "/@did:plc:bob");
});

test("communities that failed to load say so with Try again, never an empty section", () => {
  const data = { query: "", page: 1, next: null, people: [], signedIn: false, newMembers: [], communities: null };
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Communities couldn't be loaded")).toBeInTheDocument();
});

test("a page everyone was left out of still leads on, and never reads as the end of the list", () => {
  for (const query of ["", "ada"]) {
    const data = { query, page: 2, next: 3, people: [], signedIn: true };
    const { unmount } = render(Page, { props: { data, form: null } as unknown as Props });
    const search = query === "" ? "" : `q=${query}&`;
    expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `/explore?${search}page=3`);
    expect(screen.getByText("No one to show on this page")).toBeInTheDocument();
    expect(screen.queryByText(/No one found|no more people|No one has set up/)).not.toBeInTheDocument();
    unmount();
  }
});
