// The first-run setup roadmap: which steps a member has left, read from what they have saved, never from which pages
// they visited. Messages is only there when chat is on, and required: a saved recovery key finishes it, the chat passkey
// stays optional (docs/discrepancies.md D001). Discovery lives on home, not here.
// The privacy page is part of the profile step: the step is done once the member has a name and has chosen who sees
// their page (GET /me/page `chosen`), and resumes at the privacy page when only the choice is left.
// Messages reads chat's own answer (GET /me/chat/setup): done once ready, flagged when a setup stopped half-way, and
// optional when chat could not answer, so a chat outage never holds a member in setup.

export type StepId = "account" | "profile" | "confirmations" | "messages";
export type StepState = "done" | "next" | "to-do" | "optional" | "attention";

/** A step's page; each is a route and its own path. */
export type StepHref = "/setup/terms" | "/setup/profile" | "/setup/privacy" | "/setup/passkey" | "/setup/messages";
export type Step = Readonly<{ id: StepId; title: string; hint: string; href: StepHref; state: StepState }>;

/** What the member has saved, as the roadmap's load reads it. */
export type Saved = Readonly<{
  legal: boolean;
  profile: boolean;
  /** Whether the member has chosen who sees their page; absent counts as chosen (an older read). */
  privacy?: boolean;
  passkey: boolean;
  chat: boolean;
  /** Chat's own answer, or null when it could not be read. */
  chatSetup?: "not_started" | "key_saved" | "ready" | "needs_attention" | null;
}>;

const STEPS: readonly Omit<Step, "state">[] = [
  // The email check needs no step of its own: the gate sends a member whose email is unconfirmed to /setup/email.
  { id: "account", title: "Account", hint: "Terms and email", href: "/setup/terms" },
  { id: "profile", title: "Profile", hint: "Your name, picture and privacy", href: "/setup/profile" },
  { id: "confirmations", title: "Confirmations", hint: "A way to confirm actions", href: "/setup/passkey" },
  { id: "messages", title: "Messages", hint: "Set up encrypted chat", href: "/setup/messages" },
];

const shown = (chat: boolean) => STEPS.filter((step) => step.id !== "messages" || chat);

export function steps(saved: Saved): readonly Step[] {
  const done: Record<StepId, boolean> = {
    account: saved.legal,
    profile: saved.profile && saved.privacy !== false,
    confirmations: saved.passkey,
    messages: false,
  };
  let nextTaken = false;
  const withState = (step: Omit<Step, "state">): Step => {
    const state = nextTaken ? "to-do" : "next";
    nextTaken = true;
    return { ...step, state };
  };
  return shown(saved.chat).map((step) => {
    if (step.id === "messages") {
      if (saved.chatSetup === "ready") return { ...step, state: "done" };
      // Chat's setup stopped where no browser can finish it on its own: say so rather than offering it as new.
      if (saved.chatSetup === "needs_attention")
        return { ...step, hint: "Setup stopped part-way. Open it to see what's left.", state: "attention" };
      return saved.chatSetup == null ? { ...step, state: "optional" } : withState(step);
    }
    if (done[step.id]) return { ...step, state: "done" };
    // A name saved and no choice yet: the step goes on at the privacy page.
    if (step.id === "profile" && saved.profile) return withState({ ...step, href: "/setup/privacy" });
    return withState(step);
  });
}

/** The first required step left, or null when the required ones are all done. */
export const nextStep = (list: readonly Step[]): Step | null => list.find((step) => step.state === "next") ?? null;

/** Where a page goes once its own step is saved: the next required step, else Messages when left to do, else home. */
export function after(saved: Saved): string {
  const list = steps(saved);
  const messages = list.find((step) => step.id === "messages" && step.state !== "done");
  return nextStep(list)?.href ?? messages?.href ?? "/home";
}

/** Where a step sits on the roadmap, for a page's "2 of 4": Messages is numbered there only when chat is on. */
export function position(id: StepId, chat: boolean): { index: number; of: number } {
  const list = shown(chat);
  return { index: list.findIndex((step) => step.id === id) + 1, of: list.length };
}

const left = (list: readonly Step[], id: StepId): boolean =>
  list.some((step) => step.id === id && step.state !== "done" && step.state !== "optional");

/** Whether a step a member cannot skip is left: terms, profile and Messages. A passkey can wait (Alex, 2026-12-02). */
export const requiredLeft = (list: readonly Step[]): boolean =>
  left(list, "account") || left(list, "profile") || left(list, "messages");

/**
 * What home asks of the member: terms and profile, then Messages, then a passkey, else nothing. A passkey reminder the
 * member chose not to see again (`hidden.passkey`) is never shown; the required steps cannot be hidden.
 */
export function reminder(
  list: readonly Step[],
  hidden: Readonly<{ passkey?: boolean }> = {},
): "setup" | "passkey" | "messages" | null {
  if (left(list, "account") || left(list, "profile")) return "setup";
  if (left(list, "messages")) return "messages";
  return left(list, "confirmations") && hidden.passkey !== true ? "passkey" : null;
}
