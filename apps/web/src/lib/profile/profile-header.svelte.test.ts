// profile-header.svelte rendered in the DOM: on the member's own page the owner controls (settings, the pencil, View
// as) sit at the far end; a visitor's header has none of them.
import { render, screen } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import { expect, test, vi } from "vitest";
import ProfileHeader from "./profile-header.svelte";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const OFFICIAL = "did:plc:oooooooooooooooooooooooo";
vi.mock("$app/state", () => ({
  page: { data: { officialAccounts: ["did:plc:oooooooooooooooooooooooo"] }, url: new URL("https://unset.test/") },
}));

test("an official account's name carries the badge, and no one else's does", () => {
  const official = render(ProfileHeader, { props: { name: "Unset", did: OFFICIAL, handle: "unset.example.com" } });
  expect(screen.getByText("Official unset account")).toBeInTheDocument();
  official.unmount();
  render(ProfileHeader, { props: { name: "Ada", did: DID, handle: "ada.example.com" } });
  expect(screen.queryByText("Official unset account")).not.toBeInTheDocument();
});

test("the owner's controls link settings and the editor, and View as lists every audience", () => {
  const { container } = render(ProfileHeader, {
    props: { name: "Ada", did: DID, handle: "ada.example.com", ownPage: true },
  });
  expect(container.querySelector('a[href="/settings/profile"]')).toBeInTheDocument();
  expect(container.querySelector('a[href="/me/@ada.example.com"]')).toHaveTextContent("Edit page");
  expect(container.querySelector("[aria-pressed]")).not.toBeInTheDocument();
  expect(container.querySelector('a[href="/me/@ada.example.com?view=public&as=public"]')).toBeInTheDocument();
  expect(container.querySelector('a[href="/me/@ada.example.com?view=public&as=followers"]')).toBeInTheDocument();
  expect(container.querySelector('a[href="/me/@ada.example.com?view=public&as=friends"]')).toBeInTheDocument();
  expect(container.querySelector('a[href="/me/@ada.example.com?view=public&as=chosen"]')).toBeInTheDocument();
  expect(container.querySelector('a[href="/me/@ada.example.com?view=public&as=me"]')).toBeInTheDocument();
});

test("a handle that can't be checked now is shown, and the page is addressed by DID", () => {
  const { container } = render(ProfileHeader, {
    props: { name: "Ada", did: DID, lastHandle: "ada.example.com", ownPage: true },
  });
  expect(screen.getAllByText(/ada\.example\.com/).length).toBeGreaterThan(0);
  expect(container.querySelector(`a[href="/me/@${DID}"]`)).toHaveTextContent("Edit page");
  expect(container.querySelector('a[href*="ada.example.com"]')).not.toBeInTheDocument();
});

test("while editing, the pencil leads back to the page and is not a toggle", () => {
  const { container } = render(ProfileHeader, {
    props: {
      name: "Ada",
      did: DID,
      handle: "ada.example.com",
      ownPage: true,
      editing: true,
    },
  });
  expect(container.querySelector('a[href="/@ada.example.com"]')).toHaveTextContent("Stop editing");
  expect(container.querySelector("[aria-pressed]")).not.toBeInTheDocument();
});

test("a page that is not the member's own has no owner controls", () => {
  const { container } = render(ProfileHeader, { props: { name: "Ada", did: DID } });
  expect(container.querySelector("[data-owner-controls]")).not.toBeInTheDocument();
  expect(screen.queryByText("View as")).not.toBeInTheDocument();
});

test("brand's profile header holds the name with the @handle under it, and the owner controls last", () => {
  const { container } = render(ProfileHeader, {
    props: { name: "Ada", handle: "ada.example.com", did: DID, ownPage: true },
  });
  const header = container.querySelector("header");
  expect(header).toHaveAttribute("data-profile-header");
  const heading = screen.getByRole("heading", { level: 1 });
  expect(heading).toHaveTextContent("Ada");
  const handle = container.querySelector("[data-profile-handle]");
  expect(handle).toHaveTextContent("@ada.example.com");
  expect(heading.parentElement).toBe(handle?.parentElement);
  expect(heading.nextElementSibling).toBe(handle);
  expect(header?.lastElementChild?.previousElementSibling).toHaveAttribute("data-owner-controls");
});

test("without a handle the header shows no handle line", () => {
  const { container } = render(ProfileHeader, { props: { name: "Ada", did: DID } });
  expect(container.querySelector("[data-profile-handle]")).not.toBeInTheDocument();
  expect(container.querySelector("[data-owner-controls]")).not.toBeInTheDocument();
});

test("on the member's own page the header links the public address and offers to copy it", () => {
  render(ProfileHeader, {
    props: {
      name: "Ada",
      did: DID,
      handle: "ada.example.com",
      ownPage: true,
      origin: "https://unset.sh",
    },
  });
  expect(screen.getByRole("link", { name: "unset.sh/@ada.example.com" })).toHaveAttribute("href", "/@ada.example.com");
  expect(screen.getByRole("button", { name: "Copy your page's address" })).toHaveAttribute("type", "button");
});

test("a visitor's actions render at the far end of the header", () => {
  const actions = createRawSnippet(() => ({
    render: () => '<a href="/dm">Message</a>',
  }));
  const { container } = render(ProfileHeader, { props: { name: "Ada", did: DID, actions } });
  const message = screen.getByRole("link", { name: "Message" });
  expect(message).toHaveAttribute("href", "/dm");
  expect(container.querySelector("header")?.lastElementChild).toContainElement(message);
});

test("the avatar's arrow turns only when its own About panel is open", () => {
  const { container } = render(ProfileHeader, { props: { name: "Ada", did: DID, ownPage: true } });
  expect(
    container.querySelector('[class*="group-has-[[data-about]:popover-open]/profile:rotate-180"]'),
  ).toBeInTheDocument();
  expect(container.querySelector("section[data-about]")).toHaveAttribute("popover", "auto");
});
