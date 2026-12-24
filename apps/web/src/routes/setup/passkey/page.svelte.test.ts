// Setup's passkey page when the API wants a newer sign-in: it offers that sign-in, which comes back here.
import { render, screen } from "@testing-library/svelte";
import { openFor } from "#lib/shell/opened-for.ts";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/setup/passkey"), data: { chat: false, openedFor: "did:plc:second" } },
}));

type Props = Parameters<typeof Page>[1];
const opened = (form: object | null) =>
  render(Page, {
    props: { data: { added: false, next: "/setup/chat", skip: "/setup/chat", error: null }, form } as unknown as Props,
  });

test("a sign-in too old to add a passkey offers the window's own member to sign in again and return", () => {
  // Another member signed in since, and the page was read again for them.
  openFor("did:plc:first");
  opened({ error: "Sign out, sign in again, then add it.", signInAgain: true });
  expect(screen.getByText("Sign out, sign in again, then add it.").closest("[role=alert]")).toHaveFocus();
  const form = screen.getByRole("button", { name: "Sign in again" }).closest("form");
  expect(form).toHaveAttribute("action", "/login/again?member=did%3Aplc%3Afirst");
  expect(new FormData(form ?? undefined).get("next")).toBe("/setup/passkey");
});

test("another refusal offers no new sign-in", () => {
  opened({ error: "Try again.", signInAgain: false });
  expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
});
