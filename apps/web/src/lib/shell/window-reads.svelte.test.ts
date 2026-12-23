// One member's window while another account is signed in and after they are back: what its scripts read, what the page
// is handed, and the notice. The server's half is sign-in.test.ts, "a window opened for one member".
import { render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { expect, test, vi } from "vitest";
import Notice from "./other-account-notice.svelte";
import { OPENED_FOR_HEADER, openFor } from "./opened-for.ts";
import { guardReads } from "./window-reads.svelte.ts";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/blocked?tab=muted people") } }));

const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const at = (path: string) => new URL(path, location.href).href;
const PAGE = at("/settings/blocked/__data.json?tab=muted+people&x-sveltekit-invalidated=101");

test("a window keeps its own member's data while another is signed in, and reads again once they are back", async () => {
  let signedIn = ADA;
  // The request gate's rule, in front of data that names whoever is signed in.
  const server = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const openedFor = new Headers(init?.headers).get(OPENED_FOR_HEADER);
    return openedFor !== null && openedFor !== signedIn
      ? new Response("account.changed\n", { status: 409 })
      : new Response(`list of ${signedIn}`);
  });
  vi.stubGlobal("fetch", server);
  guardReads();
  openFor(ADA);
  render(Notice);
  expect(await (await fetch(PAGE)).text()).toBe(`list of ${ADA}`);
  expect(screen.queryByRole("alert")).toBeNull();

  signedIn = BEN;
  const refresh = await fetch(PAGE);
  expect([refresh.status, await refresh.json()]).toEqual([
    200,
    { type: "data", nodes: [{ type: "skip" }, { type: "skip" }, { type: "skip" }] },
  ]);
  await tick();
  expect(screen.getByRole("alert")).toHaveTextContent("signed in to another account");
  expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
  // Another page is not this window's to draw: SvelteKit opens it as a new document.
  expect((await fetch(at("/settings/privacy/__data.json?x-sveltekit-invalidated=001"))).status).toBe(409);
  expect((await fetch(new Request(at("/search/people?q=ali")))).status).toBe(409);

  signedIn = ADA;
  expect(await (await fetch(at("/search/people?q=ali"))).text()).toBe(`list of ${ADA}`);
  await tick();
  expect(screen.getByRole("alert")).toBeInTheDocument();
  expect(await (await fetch(PAGE)).text()).toBe(`list of ${ADA}`);
  await tick();
  expect(screen.queryByRole("alert")).toBeNull();

  // Elsewhere, and in a form's post, whose address names its member already, nothing is added.
  server.mockClear();
  await fetch("https://elsewhere.test/");
  await fetch(at("/report"), { method: "POST" });
  expect(server.mock.calls.map(([, init]) => new Headers(init?.headers).has(OPENED_FOR_HEADER))).toEqual([
    false,
    false,
  ]);
});
