// One browser is signed in to one account, so signing out in one tab signs out every tab. The page a sign-out ends on
// tells the other tabs, once the server has ended the session. A tab that was asleep then, or is gone back to, finds
// out when it is shown again. What a tab hears is only a reason to ask the server: the page a sign-out ends on can be
// opened by anyone, and that alone moves no tab. Messages name no account.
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
  /** Leaves unless this window's member is signed in; `unsure` is what to do when the server cannot say. */
  const check = async (unsure: () => void): Promise<void> => {
    if (!isMembers()) return;
    const now = await standing();
    if (now === "own") document.body.hidden = false;
    else if (now === "signed_out") leaveFor("/signed-out");
    else if (now === "another") leaveFor("/");
    else unsure();
  };
  const whenShown = () => {
    // Nothing says a sign-out happened, so a server that is away takes no one's words.
    if (document.visibilityState === "visible") void check(() => {});
  };

  channel().onmessage = ({ data }) => {
    if (data === SIGNED_OUT) void check(() => leaveFor("/signed-out"));
    // One out of view asks when it is shown.
    else if (data === OPENED) whenShown();
    else if (data === ANY_UNSAVED && pendingSave() !== null) channel().postMessage(UNSAVED);
  };
  document.addEventListener("visibilitychange", whenShown);
  // A computer that wakes shows its tabs before its network is back.
  window.addEventListener("online", whenShown);
  // Gone back to: the browser shows the page as it was left, so nothing of it is seen until the server has answered.
  window.addEventListener("pageshow", ({ persisted }) => {
    if (!persisted || !isMembers()) return;
    document.body.hidden = true;
    void check(() => location.reload());
  });
}
