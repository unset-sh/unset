// The page's start (old ADRs 0099 and 0115). Nothing is ever stored, so a page without a ticket has no session and
// starts the hop: a tab through the door's GET /sign-in, the box by asking the shell to send its frame to unset.sh.
// Back with a ticket, the page redeems it, opens a Message link's conversation, and opens the chat on the session it
// holds in memory. Renewal is the hop again, a minute before the token ends or when the server stops taking it (not
// within a minute of signing in, which would only loop). Before any of it, the page takes the one-tab lock.
import type { ChatSession, ChatState } from "./core/chat.ts";
import { type BoxMessage, type DockLayout, shellMessage, type Theme, webOriginOf } from "./core/dock.ts";
import {
  chatIdFor,
  claimSetup,
  dockState,
  logOutDevice,
  publicNames,
  pushKey,
  redeem,
  releaseSetup,
} from "./core/door.ts";
import { hopPath, messageTarget, renewDelayMs, takeTicket } from "./core/sign-in.ts";
import { holdTabLock } from "./core/tab-lock.ts";
import { type Chat, openChat } from "./matrix/client.ts";

const TOO_SOON_MS = 60_000;
/** How long the box waits for its ticket after asking the shell for the hop. */
const DOCK_WAIT_MS = 15_000;

const door = window.fetch.bind(window);
const here = () => `${window.location.pathname}${window.location.search}`;

/** unset.sh's light, dark or device choice, as brand's tokens read it. */
const applyTheme = (theme: Theme) => document.documentElement.setAttribute("data-theme", theme);

type Start = {
  readonly onState: (state: ChatState) => void;
  readonly dock: boolean;
  /** Starts sign-in again: the tab hops, the box asks the shell. */
  readonly renew: () => void;
  readonly seen: () => boolean;
  readonly onChat?: (chat: Chat, session: ChatSession) => void;
};

/** The lock, then the ticket, then the chat; `start.onState` hears nothing once another tab takes chat over. */
async function run(start: Start, ticket: string | null, noTicket: () => void): Promise<void> {
  const elsewhere = new AbortController();
  const onState = (state: ChatState) => {
    if (!elsewhere.signal.aborted) start.onState(state);
  };
  const lost = () => {
    elsewhere.abort();
    start.onState({ kind: "open_elsewhere", useHere: () => void useHere() });
  };
  const useHere = async () => {
    const outcome = await holdTabLock(navigator.locks, "take_over", lost);
    if (outcome === "held") start.renew();
    else start.onState({ kind: "error", code: "tab_lock_unavailable" });
  };
  const outcome = await holdTabLock(navigator.locks, "if_free", lost);
  if (outcome === "unavailable") return start.onState({ kind: "error", code: "tab_lock_unavailable" });
  if (outcome === "elsewhere") return lost();
  if (ticket === null) return noTicket();

  const redeemed = await redeem(door, ticket, start.dock);
  if (redeemed.kind === "refused") return onState({ kind: "error", code: redeemed.code });
  const { session } = redeemed;
  const signedInAt = Date.now();
  if (!start.dock) window.history.replaceState(null, "", redeemed.returnTo);
  const did = messageTarget(redeemed.returnTo);
  const openWith = did === null ? null : ((await chatIdFor(door, session.deviceId, did)) ?? "not_found");
  window.setTimeout(() => elsewhere.signal.aborted || start.renew(), renewDelayMs(session.expiresAtMs, signedInAt));
  const chat = await openChat(session, {
    baseUrl: window.location.origin,
    takenOver: elsewhere.signal,
    onState,
    onSignedOut: () => {
      if (elsewhere.signal.aborted) return;
      if (Date.now() - signedInAt < TOO_SOON_MS) return onState({ kind: "error", code: "session_refused" });
      start.renew();
    },
    door: {
      claim: () => claimSetup(door, session.deviceId),
      release: () => releaseSetup(door, session.deviceId),
      pushKey: () => pushKey(door, session.deviceId),
      logOut: () => logOutDevice(door, session.deviceId),
      names: publicNames(door, session.deviceId),
    },
    openWith,
    seen: start.seen,
  });
  start.onChat?.(chat, session);
}

/** A unset.cc tab: back from the hop at `/#ticket=…`, or with no ticket, off to the hop. */
export function bootTab(onState: (state: ChatState) => void): Promise<void> {
  const ticket = takeTicket(window);
  const hop = () => window.location.replace(hopPath(here()));
  return run({ onState, dock: false, renew: hop, seen: () => document.visibilityState === "visible" }, ticket, hop);
}

export type Box = {
  readonly layout: (kind: DockLayout) => void;
  readonly close: () => void;
  /** The chat icon's number while the box is ready (core/conversations.ts unreadChats). */
  readonly count: (unread: number) => void;
};

/**
 * The box framed on unset.sh (core/dock.ts has its messages). `onOpen` hears a Message link's chat id once the box is
 * signed in, `onList` the shell's chat icon.
 */
export function bootDock(
  onState: (state: ChatState) => void,
  onOpen: (chatId: string | null) => void,
  onList: () => void,
): Box {
  const webOrigin = webOriginOf(document.querySelector('meta[name="unset-web-origin"]')?.getAttribute("content"));
  const parent = window.parent;
  const tell = (message: BoxMessage) => webOrigin !== null && parent.postMessage(message, webOrigin);
  const box: Box = {
    layout: (kind) => tell({ type: "unset.dock.layout", kind }),
    close: () => tell({ type: "unset.dock.close" }),
    count: (unread) => tell({ type: "unset.dock.count", unread }),
  };
  if (webOrigin === null || parent === window) {
    onState({ kind: "error", code: "no_shell" });
    return box;
  }
  let shown = false;
  let chat: Chat | null = null;
  let session: ChatSession | null = null;
  let asked: string | null = null;
  const open = async (did: string) => {
    if (session === null) return void (asked = did);
    onOpen(await chatIdFor(door, session.deviceId, did));
  };
  window.addEventListener("message", (event) => {
    const message = shellMessage(event, parent, webOrigin);
    if (message?.kind === "open") void open(message.did);
    else if (message?.kind === "list") onList();
    else if (message?.kind === "shown") shown = message.shown;
    else if (message?.kind === "theme") applyTheme(message.theme);
    else if (message?.kind === "log_out") {
      void (chat?.logOut() ?? Promise.resolve(false)).then((done) => tell({ type: "unset.dock.logged_out", done }));
    }
  });
  const ticket = takeTicket(window);
  const signIn = async () => {
    tell({ type: "unset.dock.count", unread: null });
    const state = await dockState(door);
    if (state === null) return onState({ kind: "error", code: "unavailable" });
    tell({ type: "unset.dock.sign_in", state });
    window.setTimeout(() => onState({ kind: "error", code: "no_shell" }), DOCK_WAIT_MS);
  };
  const report = (state: ChatState) => {
    if (state.kind !== "ready") tell({ type: "unset.dock.count", unread: null });
    onState(state);
  };
  void run(
    {
      onState: report,
      dock: true,
      renew: () => void signIn(),
      seen: () => shown && document.visibilityState === "visible",
      onChat: (opened, signedIn) => {
        chat = opened;
        session = signedIn;
        if (asked !== null) void open(asked);
      },
    },
    ticket,
    () => void signIn(),
  );
  box.layout("list");
  return box;
}
