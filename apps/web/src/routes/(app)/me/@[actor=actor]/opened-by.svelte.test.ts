// A page that stays open while another tab signs in as somebody else. Whatever reloads it then reads the root layout for
// the new member, while a read of their page that fails keeps the editor and its words. What the editor sends still names
// the member it was opened for, and the request gate refuses that for another session (sign-in.test.ts, "a window opened
// for one member").
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, expect, test, vi } from "vitest";
import { page as state } from "$app/state";
import { openedForOf } from "#lib/server/http/policy.ts";
import Page from "./+page.svelte";

vi.mock("$app/state", () => {
  const page = $state({
    url: new URL("https://unset.test/me/@ada.unset.test"),
    params: { actor: "ada.unset.test" },
    route: {},
    data: {},
  });
  return { page };
});
afterEach(() => vi.unstubAllGlobals());

const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (each) => each.charCodeAt(0),
);
const adas = {
  profile: { did: ADA, handle: "ada.unset.test" },
  name: "Ada",
  cards: [{ kind: "text", text: "Stored", rkey: "3jzfcijpj2z2a", cid: "cid-1" }],
  publicCards: [],
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: "public",
  style: null,
};
const signedIn = (did: string) => Object.assign(state, { data: { openedFor: did } });
const named = (address: string | null) => openedForOf(new URL(address ?? "", "https://unset.test"));

test("after another member signs in and their page cannot be read, the editor still sends as the one it was opened for", async () => {
  signedIn(ADA);
  const view = render(Page, { props: { data: adas, form: null } as never });
  await fireEvent.keyDown(document.body, { key: "n" });
  await fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /^Pictures/ }));
  await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));

  signedIn(BEN);
  await view.rerender({ data: { ...adas, profile: null, name: "", cards: [], pageLevel: null }, form: null } as never);

  expect(screen.getByText(/couldn't be refreshed just now/)).toBeInTheDocument();
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(named(view.container.querySelector("form")?.getAttribute("action") ?? null)).toBe(ADA);

  const sent: string[] = [];
  vi.stubGlobal("fetch", async (address: string) => {
    sent.push(address);
    return new Response("account.changed", { status: 409 });
  });
  const input = screen.getAllByRole("article")[1]?.querySelector<HTMLInputElement>("input[type=file]");
  // jsdom's File cannot be read as a browser's can.
  const file = Object.assign(new File([PNG], "mug.png", { type: "image/png" }), {
    arrayBuffer: async () => PNG.buffer,
  });
  await fireEvent.change(input as HTMLInputElement, { target: { files: [file] } });
  await waitFor(() => expect(sent.map(named)).toEqual([ADA]));

  await fireEvent.click(screen.getByRole("button", { name: /^Text card.* actions$/ }));
  await fireEvent.click(await screen.findByRole("menuitem", { name: /who sees/i }));
  await fireEvent.click(await screen.findByRole("menuitemradio", { name: /only me/i }));
  await waitFor(() => expect(sent.map(named)).toEqual([ADA, ADA]));
});
