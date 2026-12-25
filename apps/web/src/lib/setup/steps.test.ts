import { describe, expect, test } from "vitest";
import { after, nextStep, position, reminder, requiredLeft, steps } from "./steps.ts";

const states = (saved: Parameters<typeof steps>[0]) => steps(saved).map((step) => `${step.id}:${step.state}`);

describe("setup steps", () => {
  test("a_new_member_starts_at_the_account_and_messages_is_a_step_unless_chat_cannot_answer", () => {
    expect(states({ legal: false, profile: false, passkey: false, chat: true, chatSetup: "not_started" })).toEqual([
      "account:next",
      "profile:to-do",
      "confirmations:to-do",
      "messages:to-do",
    ]);
    expect(states({ legal: true, profile: false, passkey: false, chat: true })).toEqual([
      "account:done",
      "profile:next",
      "confirmations:to-do",
      "messages:optional",
    ]);
  });

  test("resuming_goes_to_the_first_required_step_left_whatever_order_it_was_saved_in", () => {
    const list = steps({ legal: true, profile: false, passkey: true, chat: true });
    expect(nextStep(list)?.href).toBe("/setup/profile");
    expect(after({ legal: true, profile: true, passkey: false, chat: false })).toBe("/setup/passkey");
  });

  test("a_name_saved_without_a_privacy_choice_resumes_at_the_privacy_page", () => {
    const saved = { legal: true, profile: true, privacy: false, passkey: true, chat: false };
    expect(nextStep(steps(saved))?.href).toBe("/setup/privacy");
    expect(after(saved)).toBe("/setup/privacy");
    expect(after({ ...saved, privacy: true })).toBe("/home");
  });

  test("a_privacy_choice_that_could_not_be_read_is_neither_done_nor_asked_for", () => {
    const saved = { legal: true, profile: true, privacy: null, passkey: true, chat: false };
    expect(steps(saved)[1]).toMatchObject({ state: "unread", href: "/setup/privacy" });
    expect(steps({ ...saved, profile: null })[1]).toMatchObject({ state: "unread", href: "/setup/profile" });
    for (const each of [saved, { ...saved, profile: null }]) {
      expect(nextStep(steps(each))).toBeNull();
      expect(requiredLeft(steps(each))).toBe(false);
      expect(reminder(steps(each))).toBeNull();
      expect(after(each)).toBe("/home");
    }
    // What was read still counts: a page known to have no name goes on asking for one.
    expect(nextStep(steps({ ...saved, profile: false }))?.href).toBe("/setup/profile");
  });

  test("with_the_required_steps_done_messages_comes_next_or_home_when_chat_is_off", () => {
    expect(nextStep(steps({ legal: true, profile: true, passkey: true, chat: true }))).toBeNull();
    expect(after({ legal: true, profile: true, passkey: true, chat: true })).toBe("/setup/messages");
    expect(
      nextStep(steps({ legal: true, profile: true, passkey: true, chat: true, chatSetup: "not_started" }))?.href,
    ).toBe("/setup/messages");
    expect(after({ legal: true, profile: true, passkey: true, chat: false })).toBe("/home");
    expect(states({ legal: true, profile: true, passkey: true, chat: false })).toEqual([
      "account:done",
      "profile:done",
      "confirmations:done",
    ]);
  });

  test("messages_follow_chats_own_answer_and_home_reminds_what_is_left", () => {
    const done = { legal: true, profile: true, passkey: true, chat: true } as const;
    expect(states({ ...done, chatSetup: "ready" }).at(-1)).toBe("messages:done");
    expect(states({ ...done, chatSetup: "needs_attention" }).at(-1)).toBe("messages:attention");
    expect(after({ ...done, chatSetup: "ready" })).toBe("/home");
    expect(reminder(steps({ ...done, chatSetup: "not_started" }))).toBe("messages");
    expect(reminder(steps({ ...done, chatSetup: "ready" }))).toBeNull();
    expect(reminder(steps({ ...done, passkey: false, chatSetup: "ready" }))).toBe("passkey");
    expect(reminder(steps({ ...done, passkey: false, chatSetup: "not_started" }))).toBe("messages");
    expect(reminder(steps({ ...done, profile: false, passkey: false }))).toBe("setup");
    // A skipped passkey never holds the member in setup; Messages does until the key is saved.
    expect(requiredLeft(steps({ ...done, passkey: false, chatSetup: "ready" }))).toBe(false);
    expect(requiredLeft(steps({ ...done, chatSetup: "not_started" }))).toBe(true);
    expect(requiredLeft(steps({ ...done, chatSetup: "needs_attention" }))).toBe(true);
    // Chat not answering leaves Messages optional rather than holding the member in setup.
    expect(requiredLeft(steps(done))).toBe(false);
    expect(after({ ...done, chatSetup: "not_started" })).toBe("/setup/messages");
    expect(reminder(steps({ ...done, chat: false }))).toBeNull();
  });

  test("a passkey reminder the member hid stays hidden, and nothing else is hidden with it", () => {
    const done = { legal: true, profile: true, passkey: true, chat: true } as const;
    expect(reminder(steps({ ...done, passkey: false, chatSetup: "ready" }), { passkey: true })).toBeNull();
    expect(reminder(steps({ ...done, passkey: false, chatSetup: "not_started" }), { passkey: true })).toBe("messages");
    expect(reminder(steps({ ...done, profile: false, passkey: false }), { passkey: true })).toBe("setup");
  });

  test("pages_count_messages_only_when_chat_is_on", () => {
    expect(position("account", true)).toEqual({ index: 1, of: 4 });
    expect(position("confirmations", true)).toEqual({ index: 3, of: 4 });
    expect(position("messages", true)).toEqual({ index: 4, of: 4 });
    expect(position("account", false)).toEqual({ index: 1, of: 3 });
    expect(position("confirmations", false)).toEqual({ index: 3, of: 3 });
  });
});
