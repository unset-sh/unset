// The first-run setup roadmap: which steps a member has left, read from what they have saved, not which pages they
// visited. Messages is only there when chat is on: a saved recovery key finishes it, and it is optional when chat could
// not answer, so an outage never holds a member in setup. The profile step needs a name and a chosen privacy level.

export type StepId = "account" | "profile" | "confirmations" | "messages";
/** `unread`: what it needs could not be read, so it is neither done nor asked for. */
export type StepState = "done" | "next" | "to-do" | "optional" | "attention" | "unread";

/** A step's page; each is a route and its own path. */
export type StepHref = "/setup/terms" | "/setup/profile" | "/setup/privacy" | "/setup/passkey" | "/setup/messages";
export type Step = Readonly<{ id: StepId; title: string; hint: string; href: StepHref; state: StepState }>;

/** What the member has saved, as the roadmap's load reads it. */
export type Saved = Readonly<{
  legal: boolean;
  /** Whether the member has named themselves or gone past it; null when that could not be read. */
  profile: boolean | null;
  /** Whether the member has chosen who sees their page: absent counts as chosen (an older read), null could not be read. */
  privacy?: boolean | null;
  passkey: boolean;
  chat: boolean;
  /** Chat's own answer, or null when it could not be read. */
  chatSetup?: "not_started" | "key_saved" | "ready" | "needs_attention" | null;
}>;

const STEPS: readonly Omit<Step, "state">[] = [
  // The email check needs no step of its own: the gate sends a member whose email is unconfirmed to /setup/email.
  { id: "account", title: "Account", hint: "Terms and email", href: "/setup/terms" },
  { id: "profile", title: "Your page", hint: "Your name, picture and privacy", href: "/setup/profile" },
  { id: "confirmations", title: "Confirmations", hint: "A way to confirm actions", href: "/setup/passkey" },
  { id: "messages", title: "Messages", hint: "Set up Messages", href: "/setup/messages" },
];

const shown = (chat: boolean) => STEPS.filter((step) => step.id !== "messages" || chat);

export function steps(saved: Saved): readonly Step[] {
  const done: Record<StepId, boolean> = {
    account: saved.legal,
    profile: saved.profile === true && saved.privacy !== false,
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
    if (step.id === "profile" && saved.profile !== false && (saved.profile === null || saved.privacy === null))
      return { ...step, state: "unread", ...(saved.profile === null ? {} : { href: "/setup/privacy" as const }) };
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
  list.some((step) => step.id === id && !["done", "optional", "unread"].includes(step.state));

/** Whether a step a member cannot skip is left: terms, profile and Messages. A passkey can wait. */
export const requiredLeft = (list: readonly Step[]): boolean =>
  left(list, "account") || left(list, "profile") || left(list, "messages");

/** What home asks of the member: terms and profile, then Messages, then a passkey, else nothing. A passkey reminder the member hid is never shown. */
export function reminder(
  list: readonly Step[],
  hidden: Readonly<{ passkey?: boolean }> = {},
): "setup" | "passkey" | "messages" | null {
  if (left(list, "account") || left(list, "profile")) return "setup";
  if (left(list, "messages")) return "messages";
  return left(list, "confirmations") && hidden.passkey !== true ? "passkey" : null;
}
