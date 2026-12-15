import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/communities") } }));

type Props = Parameters<typeof Page>[1];

test("a list that failed to load says so with Try again, never 'not in a community yet'", () => {
  const data = { signedIn: true, communities: null, error: "Communities can't be reached right now. Try again." };
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your communities couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/communities");
  expect(screen.queryByText(/not in a community yet/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Sign in/)).not.toBeInTheDocument();
});
