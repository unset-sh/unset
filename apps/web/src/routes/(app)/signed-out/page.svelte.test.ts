// After signing out, focus starts at the page's own words, so the next Tab is its Sign in again button.
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import Page from "./+page.svelte";

const { page } = vi.hoisted(() => ({ page: { url: new URL("https://unset.test/signed-out") } }));
vi.mock("$app/state", () => ({ page }));

beforeEach(() => {
  page.url = new URL("https://unset.test/signed-out");
});

test("the heading holds focus and the way back in is one Tab away", async () => {
  render(Page);
  const heading = screen.getByRole("heading", { level: 1, name: "You are signed out of unset" });
  expect(heading).toHaveFocus();
  await userEvent.tab();
  const again = screen.getByRole("link", { name: "Sign in again" });
  expect(again).toHaveFocus();
  expect(again).toHaveAttribute("href", "/login");
  // The heading only takes focus from the page: going back does not stop on it.
  await userEvent.tab({ shift: true });
  expect(heading).not.toHaveFocus();
});

test("while the account is still being deleted the page says so and offers no sign-in", () => {
  page.url = new URL("https://unset.test/signed-out?deleted=soon");
  render(Page);
  expect(screen.getByRole("heading", { level: 1, name: "Your unset account is being deleted" })).toHaveFocus();
  expect(screen.queryByRole("link")).toBeNull();
});

test("records unset may not delete are named as staying, after a deletion only", () => {
  for (const [query, shown] of [
    ["?deleted=1&records=left", 1],
    ["?deleted=soon&records=left", 1],
    ["?deleted=1", 0],
    ["?records=left", 0],
  ] as const) {
    page.url = new URL(`https://unset.test/signed-out${query}`);
    const { unmount } = render(Page);
    expect(screen.queryAllByText(/Some records had to stay with your account provider/), query).toHaveLength(shown);
    unmount();
  }
});

test("after a deletion, however far it is, the page says nothing of records but that those left are the member's", () => {
  for (const query of ["?deleted=1", "?deleted=soon"]) {
    page.url = new URL(`https://unset.test/signed-out${query}`);
    const { container, unmount } = render(Page);
    expect(container, query).toHaveTextContent(
      "Your account with your account provider still exists. Any records that remain there are under your control.",
    );
    unmount();
  }
});
