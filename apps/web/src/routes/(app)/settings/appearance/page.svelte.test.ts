import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/appearance") } }));

type Props = Parameters<typeof Page>[1];

test("a page look that failed to load says so with Try again", () => {
  render(Page, {
    props: { data: { theme: "system", pageStyle: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your page's look couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/settings/appearance");
});
