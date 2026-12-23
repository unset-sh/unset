// One browser is signed in to one account, so signing out in one tab signs out every tab. The page a sign-out ends on
// tells the other tabs, once the server has ended the session. What a tab hears is only a reason to ask the server: the
// page a sign-out ends on can be opened by anyone, and that alone moves no tab. Messages name no account.
//
// A window shows its member's page only while it is certain they are still signed in. The server's yes counts for
// CERTAIN_FOR_MS, and until a tab is told, put to sleep or gone back to. Without one the page is covered, typed words
// and all, and comes back with the next yes. Only a sign-out the server confirms, or another account, empties it.
import { coverPage } from "./cover.ts";
import { openedForValue, VISITOR } from "./opened-for.ts";
import { pendingSave, signOut } from "./unsaved.ts";

const CHANNEL = "unset-tabs";
const SIGNED_OUT = "signed-out";
const OPENED = "opened";
const ANY_UNSAVED = "unsaved?";
const UNSAVED = "unsaved";
/** How long a sign-out waits for a tab with unsaved words; an open tab answers in a few milliseconds. */
const ANSWER_WAIT_MS = 200;
const CHECK_TIMEOUT_MS = 5_000;
const CERTAIN_FOR_MS = 5 * 60_000;
/** How often a window in view asks, in case it missed the message. */
const ASK_EVERY_MS = 2 * 60_000;
/** How often a covered window in view asks again. */
const RETRY_MS = 5_000;

type Standing = "own" | "signed_out" | "another" | "unknown";

/** Who is signed in now, as against the member this window was opened for. */
async function standing(): Promise<Standing> {
  try {
    const { status } = await fetch("/session", { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (status === 204) return "own";
    if (status === 401) return "signed_out";
    return status === 409 ? "another" : "unknown";
  } catch {
    return "unknown";
  }
}

/** Takes the account off the screen at once, unsaved words included, then opens what the browser may show now. */
function leaveFor(address: "/" | "/signed-out"): void {
  signOut.leaving = true;
  document.title = "unset";
  document.body.replaceChildren();
  location.replace(address);
}

const isMembers = (): boolean => ![undefined, VISITOR].includes(openedForValue());

let shared: BroadcastChannel | undefined;
/** This window's one channel: a channel hears every other one, so a second here would answer for another tab. */
const channel = (): BroadcastChannel => (shared ??= new BroadcastChannel(CHANNEL));

/** Tells the other tabs that this browser was signed out. */
export const tellSignedOut = (): void => channel().postMessage(SIGNED_OUT);

/**
 * Tells the other tabs that a page was opened for a member, who may be another than theirs: a session can end by itself
 * and somebody else sign in, with no sign-out in between. Call once, when this window's first page is there.
 */
export function tellOpened(): void {
  if (isMembers()) channel().postMessage(OPENED);
}

/** Whether another tab has words that are not saved. A tab the browser put to sleep does not answer. */
export function unsavedElsewhere(): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (unsaved: boolean) => {
      clearTimeout(timer);
      channel().removeEventListener("message", hear);
      resolve(unsaved);
    };
    const hear = ({ data }: MessageEvent) => data === UNSAVED && done(true);
    const timer = setTimeout(() => done(false), ANSWER_WAIT_MS);
    channel().addEventListener("message", hear);
    channel().postMessage(ANY_UNSAVED);
  });
}

/** Watches for as long as the window lives. Call once, when SvelteKit's client starts. */
export function watchSignOut(): void {
  // The server has just drawn this page for its member.
  let certainAt = Date.now();
  /** The latest question, or doubt: an answer to an earlier one says nothing about now, whatever it says. */
  let latest = 0;
  let uncover: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const inView = () => document.visibilityState === "visible";
  const cover = () => {
    if (isMembers()) uncover ??= coverPage();
  };
  /** Nothing the server said before counts any longer, an answer on its way included. */
  const doubt = () => {
    latest += 1;
    certainAt = -Infinity;
  };
  const coverUnlessCertain = () => {
    if (Date.now() - certainAt >= CERTAIN_FOR_MS) cover();
  };

  const ask = async (): Promise<void> => {
    if (!isMembers()) return;
    latest += 1;
    const mine = latest;
    const now = await standing();
    if (mine !== latest) return;
    clearTimeout(retry);
    if (now === "signed_out") leaveFor("/signed-out");
    else if (now === "another") leaveFor("/");
    else if (now === "own") {
      certainAt = Date.now();
      uncover?.();
      uncover = undefined;
    } else {
      coverUnlessCertain();
      if (uncover !== undefined && inView()) retry = setTimeout(back, RETRY_MS);
    }
  };
  /**
   * Before the browser draws the page again: what is no longer certain is covered first, then asked about. A tab that
   * was only out of view is not covered for that: it heard every message meanwhile, since a BroadcastChannel reaches
   * each fully active document, in view or not (https://html.spec.whatwg.org/multipage/web-messaging.html, "eligible
   * for messaging"). A frozen tab hears nothing until it wakes, and was covered as it froze.
   */
  const back = () => {
    coverUnlessCertain();
    if (inView()) void ask();
  };
  const coverNow = () => {
    doubt();
    cover();
  };

  channel().onmessage = ({ data }) => {
    if (data === ANY_UNSAVED && pendingSave() !== null) channel().postMessage(UNSAVED);
    // Nothing was ended, so the page stays as it is meanwhile. One out of view asks when it is shown.
    if (data === OPENED) back();
    if (data !== SIGNED_OUT) return;
    coverNow();
    void ask();
  };
  document.addEventListener("visibilitychange", back);
  window.addEventListener("online", back);
  // Out of view this only covers. A computer that slept runs it late, and finds its last yes too old.
  setInterval(back, ASK_EVERY_MS);
  // Where the browser says so (Page Lifecycle), and for the back/forward cache, the page is covered as it is put away:
  // no message reaches it there, and its first picture afterwards must not be the member's.
  document.addEventListener("freeze", coverNow);
  document.addEventListener("resume", back);
  window.addEventListener("pagehide", ({ persisted }) => persisted && coverNow());
  window.addEventListener("pageshow", ({ persisted }) => {
    if (!persisted) return;
    // Where a sign-out was sent from, and refused.
    signOut.leaving = false;
    back();
  });
}
