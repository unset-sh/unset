// A window that is told, or finds out, that its browser was signed out. Two real tabs: e2e/built-web/signed-out-tabs.e2e.ts.
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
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
const replace = vi.fn();
const other = new BroadcastChannel("unset-tabs");
let visibility: DocumentVisibilityState = "visible";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "Date"] });
  vi.stubGlobal("fetch", asked);
  vi.stubGlobal("location", { href: location.href, replace });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  openFor("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa");
  watchSignOut();
});
beforeEach(async () => {
  // Each test starts in view, certain and uncovered.
  visibility = "visible";
  signOut.leaving = false;
  answers = 204;
  document.body.innerHTML = '<div id="app"><textarea>Ada\'s words</textarea></div>';
  delete document.documentElement.dataset["covered"];
  shown();
  await settled();
  vi.clearAllMocks();
});

const settled = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await new Promise((done) => setImmediate(done));
};
const shown = () => document.dispatchEvent(new Event("visibilitychange"));
const at = (name: string, persisted?: boolean) =>
  (persisted === undefined ? document : window).dispatchEvent(
    persisted === undefined ? new Event(name) : new PageTransitionEvent(name, { persisted }),
  );
const told = async () => {
  other.postMessage("signed-out");
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
};
const covered = () => document.documentElement.dataset["covered"] !== undefined;
const words = () => document.querySelector("textarea")?.value;
const MINUTE = 60_000;

/** Each way a window comes to doubt, up to the moment it asks. */
const DOUBTS: [string, () => Promise<void> | void][] = [
  ["told by another tab", told],
  [
    "frozen and woken",
    () => {
      at("freeze");
      expect(covered()).toBe(true);
      at("resume");
    },
  ],
  [
    "gone back to",
    () => {
      at("pagehide", true);
      expect(covered()).toBe(true);
      at("pageshow", true);
    },
  ],
  [
    "shown after a long while out of view",
    async () => {
      visibility = "hidden";
      shown();
      await vi.advanceTimersByTimeAsync(7 * MINUTE);
      expect([covered(), asked.mock.calls.length]).toEqual([true, 0]);
      visibility = "visible";
      shown();
    },
  ],
  [
    "awake after the computer slept",
    () => {
      vi.setSystemTime(Date.now() + 60 * MINUTE);
      shown();
      expect(covered()).toBe(true);
    },
  ],
];

describe.each(DOUBTS)("%s", (_, doubting) => {
  test("it is emptied once signed out", async () => {
    answers = 401;
    await doubting();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/signed-out"));
    expect(document.body).toBeEmptyDOMElement();
    // The page's own question about unsaved words lets it go.
    expect(signOut.leaving).toBe(true);
  });

  test("it opens the other account's page when that is signed in", async () => {
    answers = 409;
    await doubting();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(document.body).toBeEmptyDOMElement();
  });

  test("without an answer it stays covered with its words, asks again, and comes back with a yes", async () => {
    answers = "nothing";
    document.querySelector("textarea")?.focus();
    await doubting();
    await settled();
    expect([covered(), words(), replace.mock.calls]).toEqual([true, "Ada's words", []]);
    expect(document.title).toBe("unset");
    asked.mockClear();
    await vi.advanceTimersByTimeAsync(5_000);
    expect([asked.mock.calls.length, covered()]).toEqual([1, true]);
    answers = 204;
    window.dispatchEvent(new Event("online"));
    await settled();
    expect([covered(), words(), document.body.children.length]).toEqual([false, "Ada's words", 1]);
    expect(document.querySelector("textarea")).toHaveFocus();
  });
});

test("a glance at another tab covers nothing, and still asks", async () => {
  visibility = "hidden";
  shown();
  await vi.advanceTimersByTimeAsync(30_000);
  visibility = "visible";
  shown();
  expect(covered()).toBe(false);
  await settled();
  expect(asked).toHaveBeenCalledTimes(1);
});

test("beside a page opened for a member it asks, uncovered, and leaves only for another account", async () => {
  const opened = async () => {
    asked.mockClear();
    other.postMessage("opened");
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    await settled();
  };
  await opened();
  answers = "nothing";
  await opened();
  expect([covered(), words(), replace.mock.calls]).toEqual([false, "Ada's words", []]);
  answers = 409;
  await opened();
  expect(replace).toHaveBeenCalledWith("/");
});

test("in view it asks every two minutes, and is covered once no yes is five minutes old", async () => {
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(asked).toHaveBeenCalledTimes(1);
  answers = "nothing";
  await vi.advanceTimersByTimeAsync(4 * MINUTE);
  expect(covered()).toBe(false);
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect([covered(), words()]).toEqual([true, "Ada's words"]);
  answers = 401;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(replace).toHaveBeenCalledWith("/signed-out");
});

test("the window a refused sign-out was sent from works again when it is gone back to", async () => {
  signOut.leaving = true;
  at("pagehide", true);
  at("pageshow", true);
  await settled();
  expect([covered(), signOut.leaving]).toEqual([false, false]);
});

test("out of view it hears of a sign-out and is emptied there", async () => {
  visibility = "hidden";
  shown();
  answers = 401;
  await told();
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/signed-out"));
});

test.each([401, 409])("an older %i that comes after a newer yes does nothing", async (status) => {
  const older = Promise.withResolvers<Response>();
  asked.mockImplementationOnce(() => older.promise);
  shown();
  shown();
  await settled();
  expect(asked).toHaveBeenCalledTimes(2);
  older.resolve(new Response(null, { status }));
  await settled();
  expect([covered(), words(), replace.mock.calls, signOut.leaving]).toEqual([false, "Ada's words", [], false]);
});

test("a yes from before the message does not count", async () => {
  const early = Promise.withResolvers<Response>();
  asked.mockImplementationOnce(() => early.promise);
  shown();
  answers = "nothing";
  asked.mockClear();
  await told();
  early.resolve(new Response(null, { status: 204 }));
  await settled();
  expect(covered()).toBe(true);
});

test("another tab's unsaved words are heard of, this window's own are not taken for them", async () => {
  const takeBack = offerSave(async () => true);
  const asking = unsavedElsewhere();
  await vi.advanceTimersByTimeAsync(200);
  expect(await asking).toBe(false);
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
  // Once the later message is answered, the earlier one was heard and not answered.
  await told();
  expect(heard).not.toHaveBeenCalled();
});
