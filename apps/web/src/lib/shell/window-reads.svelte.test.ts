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
  // The shell's own read finding nobody there does not say that the first member is back.
  server.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect((await fetch(PAGE.replace("=101", "=010"))).status).toBe(200);
  await tick();
  expect(screen.getByRole("alert")).toBeInTheDocument();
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

const SKIPS = { type: "data", nodes: [{ type: "skip" }, { type: "skip" }, { type: "skip" }] };
const data = (nodes: unknown[]) => async () => new Response(`${JSON.stringify({ type: "data", nodes })}\n`);
test.each([
  ["cannot reach the server", async () => Promise.reject(new TypeError("Failed to fetch"))],
  ["is answered 503", async () => new Response("unavailable", { status: 503 })],
  ["is answered by something else than page data", async () => new Response("<p>Sign in to this network</p>")],
  ["fails in a load", data([null, { type: "error", error: { message: "x" } }, null])],
  ["leads elsewhere", async () => new Response('{"type":"redirect","location":"/login"}')],
])("the shell's own read leaves the page as it is when it %s; one the member asked for does not", async (_, answer) => {
  vi.stubGlobal("fetch", vi.fn(answer));
  guardReads();
  openFor(ADA);
  const read = async (mask: string, page = "/settings/blocked/__data.json?tab=muted+people&") => {
    const given = await fetch(at(`${page}x-sveltekit-invalidated=${mask}`)).catch(() => undefined);
    return given === undefined ? "failed" : await given.text();
  };
  expect(JSON.parse(await read("010"))).toEqual(SKIPS);
  // A refresh after the member's own form, and the page a link leads to.
  expect(await read("111")).not.toContain("skip");
  expect(await read("010", "/settings/privacy/__data.json?")).not.toContain("skip");
});

test("the shell's own read that is answered is given to the page", async () => {
  const nodes = [null, { type: "data", data: [{ bell: 1 }, 2], uses: {} }, { type: "skip" }];
  vi.stubGlobal("fetch", data(nodes));
  guardReads();
  openFor(ADA);
  const given = await fetch(at("/settings/blocked/__data.json?tab=muted+people&x-sveltekit-invalidated=010"));
  expect(await given.json()).toEqual({ type: "data", nodes });
});

const answerOf = (status: number, text: string) => new Response(text, { status });
const OWN = '{"type":"data","nodes":[]}\n';
const OTHERS = "account.changed\n";
const shells = () => fetch(PAGE.replace("=101", "=010"));
const notice = async () => {
  await tick();
  return screen.queryByRole("alert") !== null;
};

test("a refusal cut off before its text leaves the page as it is, and the notice as it was", async () => {
  const cut = () =>
    new Response(new ReadableStream({ start: (body) => body.error(new TypeError("network error")) }), { status: 409 });
  const server = vi.fn(async () => answerOf(200, OWN));
  vi.stubGlobal("fetch", server);
  guardReads();
  openFor(ADA);
  await fetch(PAGE);
  render(Notice);
  server.mockImplementation(async () => cut());
  expect(await (await shells()).json()).toEqual(SKIPS);
  expect(await notice()).toBe(false);
  // One the member asked for fails as before.
  await expect(fetch(PAGE)).rejects.toThrow("network error");

  server.mockImplementation(async () => answerOf(409, OTHERS));
  await shells();
  expect(await notice()).toBe(true);
  server.mockImplementation(async () => cut());
  expect(await (await shells()).json()).toEqual(SKIPS);
  expect(await notice()).toBe(true);
});

test("only a read asked after the refusal takes the notice back, not a slow one from before", async () => {
  const waiting: ((answer: Response) => void)[] = [];
  vi.stubGlobal("fetch", () => new Promise<Response>((give) => waiting.push(give)));
  guardReads();
  openFor(ADA);
  render(Notice);
  const [slow, refusedRead] = [fetch(PAGE), shells()];
  waiting[1]?.(answerOf(409, OTHERS));
  await refusedRead;
  expect(await notice()).toBe(true);
  waiting[0]?.(answerOf(200, OWN));
  await slow;
  expect(await notice()).toBe(true);
  const next = fetch(PAGE);
  waiting[2]?.(answerOf(200, OWN));
  await next;
  expect(await notice()).toBe(false);
});
