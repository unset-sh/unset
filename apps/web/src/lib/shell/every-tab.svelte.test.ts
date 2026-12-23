// A window that is told, or finds out, that its browser was signed out. Two real tabs: e2e/built-web/signed-out-tabs.e2e.ts.
import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { unsavedElsewhere, watchSignOut } from "./every-tab.ts";
import { openFor } from "./opened-for.ts";
import { offerSave, signOut } from "./unsaved.ts";

vi.mock("$app/state", () => ({ page: { data: {} } }));

/** What the server answers about this browser: a status, or no answer at all. */
let answers: number | "nothing";
const asked = vi.fn(async (_address: string) => {
  if (answers === "nothing") throw new TypeError("network");
  return new Response(null, { status: answers });
});
const [replace, reload] = [vi.fn(), vi.fn()];
const other = new BroadcastChannel("unset-tabs");

beforeAll(() => {
  vi.stubGlobal("fetch", asked);
  vi.stubGlobal("location", { href: location.href, replace, reload });
  openFor("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa");
  watchSignOut();
});
beforeEach(() => {
  vi.clearAllMocks();
  signOut.leaving = false;
  document.body.hidden = false;
  document.body.innerHTML = "<p>Ada's words</p>";
});

const shown = () => document.dispatchEvent(new Event("visibilitychange"));
const goneBackTo = () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
const told = () => other.postMessage("signed-out");
const gone = async (address: string) => {
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(address));
  expect(document.body).toBeEmptyDOMElement();
  // The page's own question about unsaved words lets it go.
  expect(signOut.leaving).toBe(true);
};
const stays = async () => {
  await vi.waitFor(() => expect(asked).toHaveBeenCalledWith("/session", expect.anything()));
  await new Promise((done) => setImmediate(done));
  expect([replace.mock.calls, reload.mock.calls, signOut.leaving]).toEqual([[], [], false]);
  expect(document.body).toHaveTextContent("Ada's words");
  expect(document.body).toBeVisible();
};

test.each([
  ["told", told],
  ["beside a page opened for a member", () => other.postMessage("opened")],
  ["shown again", shown],
  ["gone back to", goneBackTo],
  ["online again", () => window.dispatchEvent(new Event("online"))],
])("%s: it leaves once signed out, opens the other account's page, and stays for its own member", async (_, wake) => {
  answers = 401;
  wake();
  await gone("/signed-out");
  document.body.innerHTML = "<p>Ada's words</p>";
  answers = 409;
  wake();
  await gone("/");
  document.body.innerHTML = "<p>Ada's words</p>";
  vi.clearAllMocks();
  signOut.leaving = false;
  answers = 204;
  wake();
  await stays();
});

test("with no answer it leaves if told, asks for the page anew if gone back to, and else stays", async () => {
  answers = "nothing";
  shown();
  await stays();
  goneBackTo();
  expect(document.body.hidden).toBe(true);
  await vi.waitFor(() => expect(reload).toHaveBeenCalled());
  expect(document.body.hidden).toBe(true);
  told();
  await gone("/signed-out");
});

test("another tab's unsaved words are heard of, this window's own are not taken for them", async () => {
  const takeBack = offerSave(async () => true);
  expect(await unsavedElsewhere()).toBe(false);
  const heard = vi.fn();
  other.onmessage = ({ data }) => {
    heard(data);
    if (data === "unsaved?") other.postMessage("unsaved");
  };
  expect(await unsavedElsewhere()).toBe(true);
  // Asked by the other tab, this one answers while it has words of its own, and no longer.
  heard.mockClear();
  other.postMessage("unsaved?");
  await vi.waitFor(() => expect(heard).toHaveBeenCalledWith("unsaved"));
  takeBack();
  heard.mockClear();
  other.postMessage("unsaved?");
  answers = 204;
  told();
  await stays();
  expect(heard).not.toHaveBeenCalled();
});
