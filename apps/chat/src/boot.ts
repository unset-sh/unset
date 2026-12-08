// The page's start (old ADRs 0099 and 0115). Nothing is ever stored, so a page without a ticket has no session and
// starts the hop: a tab through the door's GET /sign-in, the box by asking the shell to send its frame to unset.sh.
// Back with a ticket, the page redeems it, opens a Message link's conversation, and opens the chat on the session it
// holds in memory. Renewal is the hop again, a minute before the token ends or when the server stops taking it (not
// within a minute of signing in, which would only loop). Before any of it, the page takes the one-tab lock. A ticket
// whose gate is `door` asks for the account's unset.cc chat passkey first: the door verifies its assertion (the gate)
// and hands back the recovery key it wraps, which only the PRF output from that same prompt opens (the decryption), so
// a new browser unlocks with one prompt. "Use my recovery key instead" hops again for an unset.sh step-up ticket.
import type { ChatSession, ChatState } from "./core/chat.ts";
import { type BoxMessage, type DockLayout, shellMessage, type Theme, webOriginOf } from "./core/dock.ts";
import {
  archiveVault,
  blockPartner,
  chatIdFor,
  claimSetup,
  deleteMedia,
  dockState,
  forgetPasskeys,
  keepPasskey,
  logOutDevice,
  publicNames,
  pushKey,
  readSpaceCopy,
  redeem,
  type Redeemed,
  releaseOnHide,
  releaseSetup,
  reportPartner,
  saveSpaceCopy,
  setupInterrupted,
  signInPasskeys,
  linkWebPasskey,
  webPasskeySalt,
  spaceCopyStatus,
} from "./core/door.ts";
import {
  addPasskey,
  linkPasskey,
  type PasskeyAnswer,
  passkeySignIn,
  ticketGate,
  unlockWith,
  unwrapKey,
} from "./core/passkey-unlock.ts";
import { browserAuthenticator } from "./core/webauthn.ts";
import { type HopKind, hopPath, messageTarget, renewDelayMs, takeTicket } from "./core/sign-in.ts";
import { holdTabLock } from "./core/tab-lock.ts";
import { type Chat, openChat } from "./matrix/client.ts";

const TOO_SOON_MS = 60_000;
/** How long the box waits for its ticket after asking the shell for the hop. */
const DOCK_WAIT_MS = 15_000;

const door = window.fetch.bind(window);
const authenticator = browserAuthenticator(navigator.credentials, window.location.hostname);
// The member's unset.sh passkey, asked for on unset.sh's rpId (its /.well-known/webauthn names this origin).
const unsetSh = webOriginOf(document.querySelector('meta[name="unset-web-origin"]')?.getAttribute("content"));
const webAuthenticator =
  unsetSh === null ? null : browserAuthenticator(navigator.credentials, new URL(unsetSh).hostname);
// shortcut: a user-agent sniff, since no feature test says a frame may not create a passkey; Safari refuses `create` in
// a cross-origin frame (spike-prf Q2). Drop it once Safari allows it or exposes a test.
const SAFARI = /^((?!chrome|chromium|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);
const here = () => `${window.location.pathname}${window.location.search}`;

/** unset.sh's light, dark or device choice, as brand's tokens read it. */
const applyTheme = (theme: Theme) => document.documentElement.setAttribute("data-theme", theme);

type Start = {
  readonly onState: (state: ChatState) => void;
  readonly dock: boolean;
  /**
   * Starts sign-in again: the tab hops, the box asks the shell; `step-up` for the recovery key over the passkey,
   * `reset` and `force-reset` (a tab only) for "Start setup again" and "Lost your passkey and recovery key?".
   */
  readonly renew: (kind?: HopKind) => void;
  readonly seen: () => boolean;
  readonly onChat?: (chat: Chat, session: ChatSession) => void;
};

/** This browser's mark that its chat device unlocked once (the box's storage is partitioned, so it is the box's own). */
const UNLOCKED = "unset-chat:unlocked";
const unlockedHere = (): boolean => {
  try {
    return localStorage.getItem(UNLOCKED) !== null;
  } catch {
    return false;
  }
};
const markUnlocked = (): void => {
  try {
    localStorage.setItem(UNLOCKED, "1");
  } catch {
    // No storage, no shortcut: the passkey is asked each time.
  }
};
const isPasskeyRefusal = (redeemed: Redeemed): boolean =>
  redeemed.kind === "refused" && redeemed.code === "passkey_refused";

/** The lock, then the ticket, then the chat; `start.onState` hears nothing once another tab takes chat over. */
async function run(
  start: Start,
  { ticket, reset, forceReset }: ReturnType<typeof takeTicket>,
  noTicket: () => void,
): Promise<void> {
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

  const gate = ticketGate(ticket);
  let answer: PasskeyAnswer | null = null;
  // A browser that unlocked before tries without the passkey first: the door lets its own device back in, and only a
  // new browser is asked (Alex). A stale mark costs one refused try, which leaves the ticket unspent.
  let redeemed = gate?.gate === "door" && unlockedHere() ? await redeem(door, ticket, start.dock) : null;
  if (gate?.gate === "door" && (redeemed === null || isPasskeyRefusal(redeemed))) {
    const usePasskey = await new Promise<boolean>((choose) =>
      onState({
        kind: "passkey",
        use: () => choose(true),
        recover: () => choose(false),
        ...(start.dock ? {} : { lost: () => start.renew("force-reset") }),
      }),
    );
    if (!usePasskey) return start.renew("step-up");
    onState({ kind: "signing_in" });
    const known = await signInPasskeys(door, ticket);
    // Their unset.sh passkey first; the door's own chat passkey where this browser cannot use it.
    if (known.web !== null && webAuthenticator !== null)
      answer = await passkeySignIn(webAuthenticator, gate.jti, known.web.credentials, known.web.salt);
    if (answer === null && (known.web === null || known.credentials.length > 0))
      answer = await passkeySignIn(authenticator, gate.jti, known.credentials);
    if (answer === null) return onState({ kind: "error", code: "passkey_refused" });
    redeemed = null;
  }
  redeemed ??= await redeem(door, ticket, start.dock, answer?.response, reset, forceReset);
  if (redeemed.kind === "refused") return onState({ kind: "error", code: redeemed.code });
  const { session, passkey } = redeemed;
  const { wrappedKey } = passkey;
  const unwrapped =
    answer?.prf != null && wrappedKey !== null
      ? await unwrapKey(answer.prf, answer.response.id, session.userId, wrappedKey)
      : null;
  const fed = unlockWith(unwrapped, (state) => {
    if (state.kind === "ready") markUnlocked();
    onState(state);
  });
  /** After a setup (which makes every wrapped copy stale) or a typed unlock: offer a chat passkey for this browser. */
  const afterKey = async (key: string, made: boolean) => {
    if (made) await forgetPasskeys(door, session.deviceId);
    if (fed.unlocking() || typeof PublicKeyCredential === "undefined") return;
    const keep = (response: PasskeyAnswer["response"], wrapped: string | null) =>
      keepPasskey(door, session.deviceId, response, wrapped);
    await new Promise<void>((done) =>
      onState({
        kind: "offer_passkey",
        made,
        tabOnly: start.dock && SAFARI,
        add: async () =>
          (webAuthenticator === null
            ? null
            : await linkPasskey(
                webAuthenticator,
                await webPasskeySalt(door, session.deviceId),
                (response, wrapped) => linkWebPasskey(door, session.deviceId, response, wrapped),
                passkey.challenge,
                session.userId,
                key,
              )) ?? addPasskey(authenticator, keep, passkey.challenge, session.userId, key),
        skip: done,
      }),
    );
  };
  const signedInAt = Date.now();
  if (!start.dock) window.history.replaceState(null, "", redeemed.returnTo);
  const did = messageTarget(redeemed.returnTo);
  const openWith = did === null ? null : ((await chatIdFor(door, session.deviceId, did)) ?? "not_found");
  window.setTimeout(() => elsewhere.signal.aborted || start.renew(), renewDelayMs(session.expiresAtMs, signedInAt));
  // While this tab holds the setup claim, leaving gives it back, so another browser need not wait out its two minutes.
  let claimed = false;
  window.addEventListener("pagehide", () => claimed && releaseOnHide(door, session.deviceId));
  const chat = await openChat(session, {
    baseUrl: window.location.origin,
    takenOver: elsewhere.signal,
    onState: (state) => fed.onState(state),
    onSignedOut: () => {
      if (elsewhere.signal.aborted) return;
      if (Date.now() - signedInAt < TOO_SOON_MS) return onState({ kind: "error", code: "session_refused" });
      start.renew();
    },
    door: {
      claim: async (takeOver) => {
        const outcome = await claimSetup(door, session.deviceId, takeOver);
        if (outcome !== "unavailable") claimed = outcome === "claimed";
        return outcome;
      },
      release: (saved) => {
        claimed = false;
        return releaseSetup(door, session.deviceId, saved);
      },
      interrupted: () => setupInterrupted(door, session.deviceId),
      archive: () => archiveVault(door, session.deviceId),
      restart: () => start.renew("reset"),
      lost: () => start.renew("force-reset"),
      renew: () => start.renew(),
      pushKey: () => pushKey(door, session.deviceId),
      logOut: () => logOutDevice(door, session.deviceId),
      names: publicNames(door, session.deviceId),
      deleteMedia: (mediaId) => deleteMedia(door, session.deviceId, mediaId),
      block: (chatId) => blockPartner(door, session.deviceId, chatId),
      report: (chatId, report) => reportPartner(door, session.deviceId, chatId, report),
      spaceCopy: {
        status: () => spaceCopyStatus(door, session.deviceId),
        save: (file, keyCount) => saveSpaceCopy(door, session.deviceId, file, keyCount),
        read: () => readSpaceCopy(door, session.deviceId),
      },
    },
    openWith,
    resetEnvelope: redeemed.resetEnvelope,
    forceResetEnvelope: redeemed.forceResetEnvelope,
    seen: start.seen,
    box: start.dock,
    afterKey,
  });
  start.onChat?.(chat, session);
}

/** A unset.cc tab: back from the hop at `/#ticket=…`, or with no ticket, off to the hop. */
export function bootTab(onState: (state: ChatState) => void): Promise<void> {
  const ticket = takeTicket(window);
  const hop = (kind?: HopKind) => window.location.replace(hopPath(here(), kind));
  return run({ onState, dock: false, renew: hop, seen: () => document.visibilityState === "visible" }, ticket, () =>
    hop(),
  );
}

export type Box = {
  readonly layout: (layout: DockLayout) => void;
  readonly close: () => void;
  /** The chat icon's number while the box is ready (core/conversations.ts unreadChats). */
  readonly count: (unread: number) => void;
  /** "Continue setup": the shell opens the setup tab, since the way back is its path, not the box's. */
  readonly setup: () => void;
  readonly blocked: () => void;
};

/**
 * The box framed on unset.sh (core/dock.ts has its messages). `onAsk` hears a Message link at once, so the window can
 * show the sign-in or locked state; `onOpen` hears its chat id once the box is signed in; `onMenu` the shell's chat
 * icon opening or closing the recent-chat menu.
 */
export function bootDock(
  onState: (state: ChatState) => void,
  onAsk: () => void,
  onOpen: (chatId: string | null) => void,
  onMenu: (open: boolean) => void,
): Box {
  const webOrigin = webOriginOf(document.querySelector('meta[name="unset-web-origin"]')?.getAttribute("content"));
  const parent = window.parent;
  const tell = (message: BoxMessage) => webOrigin !== null && parent.postMessage(message, webOrigin);
  const box: Box = {
    layout: (layout) => tell({ type: "unset.dock.layout", ...layout }),
    close: () => tell({ type: "unset.dock.close" }),
    count: (unread) => tell({ type: "unset.dock.count", unread }),
    setup: () => tell({ type: "unset.dock.setup" }),
    blocked: () => tell({ type: "unset.dock.blocked" }),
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
    if (message?.kind === "open") {
      onAsk();
      void open(message.did);
    } else if (message?.kind === "menu") onMenu(message.open);
    else if (message?.kind === "shown") shown = message.shown;
    else if (message?.kind === "theme") applyTheme(message.theme);
    else if (message?.kind === "log_out") {
      void (chat?.logOut() ?? Promise.resolve(false)).then((done) => tell({ type: "unset.dock.logged_out", done }));
    }
  });
  const ticket = takeTicket(window);
  const signIn = async (stepUp = false) => {
    tell({ type: "unset.dock.count", unread: null });
    const state = await dockState(door);
    if (state === null) return onState({ kind: "error", code: "unavailable" });
    tell({ type: "unset.dock.sign_in", state, stepUp });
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
      renew: (kind) => void signIn(kind === "step-up"),
      seen: () => shown && document.visibilityState === "visible",
      onChat: (opened, signedIn) => {
        chat = opened;
        session = signedIn;
        // Once: a later chat (after a lock or a sign-in again) must not open this conversation again on its own.
        const did = asked;
        asked = null;
        if (did !== null) void open(did);
      },
    },
    ticket,
    () => void signIn(),
  );
  return box;
}
