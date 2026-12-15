import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/profile") } }));

type Props = Parameters<typeof Page>[1];

test("a profile that failed to load says so with Try again", () => {
  const data = { profile: null, error: "Unset can't be reached right now." };
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your profile couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/settings/profile");
});
