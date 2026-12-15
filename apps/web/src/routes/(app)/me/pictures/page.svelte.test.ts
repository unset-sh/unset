import { render, screen } from "@testing-library/svelte";
import { beforeEach, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import Page from "./+page.svelte";

const state = vi.hoisted(() => ({ url: new URL("https://unset.test/me/pictures?shown=48") }));
vi.mock("$app/state", () => ({ page: state }));
beforeEach(() => {
  state.url = new URL("https://unset.test/me/pictures?shown=48");
});

type Props = Parameters<typeof Page>[1];
const data = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", pictures: null, avatar: null };

test("a library that failed to load says so with Try again, never 'No other pictures yet'", () => {
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your pictures couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/me/pictures?shown=48");
  expect(screen.queryByText(/No other pictures yet/)).not.toBeInTheDocument();
});

test("the form's way back says the picture was added, or why not", () => {
  state.url = new URL("https://unset.test/me/pictures?added");
  const added = render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Added to your pictures, privately.")).toBeInTheDocument();
  added.unmount();
  state.url = new URL("https://unset.test/me/pictures?error=picture.unreadable");
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText(messageOf("picture.unreadable"))).toBeInTheDocument();
});
