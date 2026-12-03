// The shell's side of the chat box protocol: who it listens to, what it accepts, and where its links go.
import { describe, expect, test } from "vitest";
import { boxMessage, dmHref, dmTarget, dockAllow, dockSignIn, messageHref, pendingAsk, setupHref } from "./dock.ts";

const CHAT = "https://unset.cc";
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const STATE = "a".repeat(43);
const frame = {} as MessageEventSource;
const from = (data: unknown, source: MessageEventSource | null = frame, origin = CHAT) => ({ source, origin, data });

describe("boxMessage", () => {
  test("takes_each_of_the_box's_messages_from_its_frame_and_origin", () => {
    expect(boxMessage(from({ type: "unset.dock.sign_in", state: STATE }), frame, CHAT)).toEqual({
      kind: "sign_in",
      state: STATE,
      stepUp: false,
    });
    expect(boxMessage(from({ type: "unset.dock.sign_in", state: STATE, stepUp: true }), frame, CHAT)).toEqual({
      kind: "sign_in",
      state: STATE,
      stepUp: true,
    });
    expect(boxMessage(from({ type: "unset.dock.layout", menu: true, window: "minimised" }), frame, CHAT)).toEqual({
      kind: "layout",
      layout: { menu: true, window: "minimised" },
    });
    expect(boxMessage(from({ type: "unset.dock.count", unread: 3 }), frame, CHAT)).toEqual({
      kind: "count",
      unread: 3,
    });
    expect(boxMessage(from({ type: "unset.dock.count", unread: null }), frame, CHAT)).toEqual({
      kind: "count",
      unread: null,
    });
    expect(boxMessage(from({ type: "unset.dock.close" }), frame, CHAT)).toEqual({ kind: "close" });
    expect(boxMessage(from({ type: "unset.dock.logged_out", done: false }), frame, CHAT)).toEqual({
      kind: "logged_out",
      done: false,
    });
    expect(boxMessage(from({ type: "unset.dock.setup" }), frame, CHAT)).toEqual({ kind: "setup" });
    expect(boxMessage(from({ type: "unset.dock.blocked" }), frame, CHAT)).toEqual({ kind: "blocked" });
  });

  test("ignores_another_origin_or_another_window", () => {
    const data = { type: "unset.dock.close" };
    expect(boxMessage(from(data, frame, "https://evil.example"), frame, CHAT)).toBeNull();
    expect(boxMessage(from(data, frame, "https://unset.sh"), frame, CHAT)).toBeNull();
    expect(boxMessage(from(data, {} as MessageEventSource), frame, CHAT)).toBeNull();
    expect(boxMessage(from(data, null), frame, CHAT)).toBeNull();
    expect(boxMessage(from(data), undefined, CHAT)).toBeNull();
  });

  test("ignores_shapes_outside_the_protocol", () => {
    for (const data of [
      null,
      "unset.dock.close",
      "unset.dock.setup",
      { type: "unset.dock.sign_in", state: "short" },
      { type: "unset.dock.layout", kind: "list" },
      { type: "unset.dock.layout", menu: "yes", window: "open" },
      { type: "unset.dock.layout", menu: false, window: "full" },
      { type: "unset.dock.count", unread: -1 },
      { type: "unset.dock.count", unread: 1.5 },
      { type: "unset.dock.count", unread: "2" },
      { type: "unset.dock.logged_out" },
      { type: "unset.dock.open", did: DID },
    ]) {
      expect(boxMessage(from(data), frame, CHAT), JSON.stringify(data)).toBeNull();
    }
  });
});

describe("links", () => {
  test("setup_opens_on_the_chat_origin_and_returns_to_this_page", () => {
    expect(setupHref(CHAT, "/@alice.test?tab=cards")).toBe(`${CHAT}/setup?return=%2F%40alice.test%3Ftab%3Dcards`);
  });

  test("the_frame_signs_in_through_web's_hop_in_dock_mode", () => {
    expect(dockSignIn(STATE)).toBe(`/chat/sign-in?state=${STATE}&dock=`);
    expect(dockSignIn(STATE, true)).toBe(`/chat/sign-in?state=${STATE}&dock=&step-up=`);
  });

  test("the_frame_delegates_webauthn_to_the_chat_origin_and_to_web's_own_confirm_page", () => {
    // 'self' alone delegates nothing to the box, which is CHAT's (spike-prf, Chrome 156).
    expect(dockAllow(CHAT)).toBe(
      "publickey-credentials-get 'self' https://unset.cc; publickey-credentials-create https://unset.cc",
    );
  });

  test("a_message_link_round_trips_and_nothing_else_is_one", () => {
    expect(dmTarget(dmHref(CHAT, DID), CHAT)).toBe(DID);
    expect(dmTarget(`https://unset.sh/dm/${DID}`, CHAT)).toBeNull();
    expect(dmTarget(`${CHAT}/dm/%E0`, CHAT)).toBeNull();
    expect(dmTarget(`${CHAT}/`, CHAT)).toBeNull();
    expect(dmTarget(`${CHAT}/dm/not-a-did`, CHAT)).toBeNull();
  });

  test("the_message_link_shows_only_on_a_readable_profile_of_someone_else", () => {
    const page = { chat: CHAT, viewer: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", did: DID };
    expect(messageHref(page)).toBe(dmHref(CHAT, DID));
    expect(messageHref({ ...page, viewer: DID })).toBeNull();
    expect(messageHref({ ...page, viewer: null })).toBeNull();
    expect(messageHref({ ...page, chat: null })).toBeNull();
  });
});

describe("pendingAsk", () => {
  const open = { type: "unset.dock.open", did: DID };

  test("tells_each_page_load_the_ask_until_the_box_is_ready", () => {
    const asked = pendingAsk();
    expect(asked.loaded()).toBeNull();
    expect(asked.press({ did: DID })).toEqual(open);
    // The first page gets it, signs in through web's hop, and the page back from the hop is told again.
    expect(asked.loaded()).toEqual(open);
    asked.count(null);
    expect(asked.loaded()).toEqual(open);
    asked.count(0);
    expect(asked.loaded()).toBeNull();
  });

  test("keeps_only_the_last_press", () => {
    const asked = pendingAsk();
    asked.press({ did: DID });
    expect(asked.press({ menu: true })).toEqual({ type: "unset.dock.menu", open: true });
    // Closed again before the box was up: the next page load is told to keep it closed.
    expect(asked.press({ menu: false })).toEqual({ type: "unset.dock.menu", open: false });
    expect(asked.loaded()).toEqual({ type: "unset.dock.menu", open: false });
  });

  test("a_ready_box_is_told_once_and_a_later_sign_in_does_not_replay_it", () => {
    const asked = pendingAsk();
    asked.count(2);
    expect(asked.press({ did: DID })).toEqual(open);
    asked.count(null);
    expect(asked.loaded()).toBeNull();
  });
});
