// After signing out, focus starts at the page's own words, so the next Tab is its Sign in again button.
import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/signed-out") } }));

test("the heading holds focus and the way back in is the next control", () => {
  render(Page);
  const heading = screen.getByRole("heading", { level: 1, name: "You are signed out of unset" });
  expect(heading).toHaveFocus();
  expect(heading).toHaveAttribute("tabindex", "-1");
  expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute("href", "/login");
});
