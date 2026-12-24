// relation-actions.svelte rendered in the DOM: ending a friendship asks first, also with no script.
import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import RelationActions from "./relation-actions.svelte";

const at = vi.hoisted(() => ({ url: new URL("https://unset.test/@ada.example.com") }));
vi.mock("$app/state", () => ({ page: at }));

const props = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", name: "Ada", follow: "none", friend: "accepted" } as const;

test("that page asks in place with a plain form, and Cancel goes back", () => {
  at.url = new URL("https://unset.test/@ada.example.com?confirm=unfriend");
  render(RelationActions, { props });
  at.url = new URL("https://unset.test/@ada.example.com");
  const question = screen.getByText("End your friendship with Ada?");
  expect(question).toBeInTheDocument();
  const form = screen.getByRole("button", { name: "End friendship" }).closest("form");
  expect(form).toHaveAttribute("method", "POST");
  expect(form).toHaveAttribute("action", "?/friend");
  expect(form?.firstElementChild).toHaveAttribute("name", "did");
  expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/@ada.example.com");
});

test("a status line is on the page for what a press did, and the buttons are not busy at rest", () => {
  render(RelationActions, { props: { ...props, friend: "none" } });
  expect(screen.getByRole("status")).toHaveTextContent(/^$/);
  expect(screen.getByRole("button", { name: "Follow Ada" })).toHaveAttribute("aria-busy", "false");
  expect(screen.getByRole("button", { name: "Add Ada as a friend" })).toHaveAttribute("aria-busy", "false");
});

test("ending a friendship and withdrawing a request send which one the page shows", () => {
  const friendship = "3lzy2ji4nxx2k";
  at.url = new URL("https://unset.test/@ada.example.com?confirm=unfriend");
  const ending = render(RelationActions, { props: { ...props, friendship } });
  at.url = new URL("https://unset.test/@ada.example.com");
  const sent = (name: string) =>
    new FormData(screen.getByRole("button", { name }).closest("form") as HTMLFormElement).get("friendship");
  expect(sent("End friendship")).toBe(friendship);
  ending.unmount();
  render(RelationActions, { props: { ...props, friend: "pending", friendship } });
  expect(sent("Friend request sent. Cancel it")).toBe(friendship);
});
