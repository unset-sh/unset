// The first-run setup roadmap: which steps a member has left, read from what they have saved, never from which pages
// they visited. Required steps come first; Messages is optional and only offered when chat is on. Discovery lives on
// home, not here.
// shortcut: the privacy page has no "saved" signal (no choice reads as public), so it counts as done with the
// profile; give it its own state once GET /me/page/audience tells an unset choice apart.
// Messages reads chat's own answer (GET /me/chat/setup): done once ready, flagged when a setup stopped half-way.

export type StepId = "account" | "profile" | "confirmations" | "messages";
export type StepState = "done" | "next" | "to-do" | "optional" | "attention";

/** A step's page; each is a route and its own path. */
export type StepHref = "/setup/terms" | "/setup/profile" | "/setup/passkey" | "/setup/messages";
export type Step = Readonly<{ id: StepId; title: string; hint: string; href: StepHref; state: StepState }>;

/** What the member has saved, as the roadmap's load reads it. */
export type Saved = Readonly<{
  legal: boolean;
  profile: boolean;
  passkey: boolean;
  chat: boolean;
  /** Chat's own answer, or null when it could not be read. */
  chatSetup?: "not_started" | "key_saved" | "ready" | "needs_attention" | null;
}>;

const STEPS: readonly Omit<Step, "state">[] = [
  // The email check needs no step of its own: the gate sends a member whose email is unconfirmed to /setup/email.
  { id: "account", title: "Account", hint: "Terms and email", href: "/setup/terms" },
  { id: "profile", title: "Profile", hint: "Your name, picture and privacy", href: "/setup/profile" },
  { id: "confirmations", title: "Confirmations", hint: "A passkey to confirm actions", href: "/setup/passkey" },
  { id: "messages", title: "Messages", hint: "Set up encrypted chat", href: "/setup/messages" },
];

export function steps(saved: Saved): readonly Step[] {
  const done: Record<StepId, boolean> = {
    account: saved.legal,
    profile: saved.profile,
    confirmations: saved.passkey,
    messages: false,
  };
  let nextTaken = false;
  return STEPS.filter((step) => step.id !== "messages" || saved.chat).map((step) => {
    if (step.id === "messages") {
      const state =
        saved.chatSetup === "ready" ? "done" : saved.chatSetup === "needs_attention" ? "attention" : "optional";
      // Chat's setup stopped where no browser can finish it on its own: say so rather than offering it as new.
      const hint = state === "attention" ? "Setup stopped part-way. Open it to see what's left." : step.hint;
      return { ...step, hint, state };
    }
    if (done[step.id]) return { ...step, state: "done" };
    const state = nextTaken ? "to-do" : "next";
    nextTaken = true;
    return { ...step, state };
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

/** Where a step sits among the numbered ones (all but optional Messages), for a page's "2 of 3". */
export function position(id: Exclude<StepId, "messages">): { index: number; of: number } {
  const numbered = STEPS.filter((step) => step.id !== "messages");
  return { index: numbered.findIndex((step) => step.id === id) + 1, of: numbered.length };
}

/** Whether a step a member cannot skip is left: the terms and the profile. A passkey can wait (Alex, 2026-12-02). */
export const requiredLeft = (list: readonly Step[]): boolean =>
  list.some((step) => (step.id === "account" || step.id === "profile") && step.state !== "done");

/** What home asks of the member: the steps they cannot skip, then a passkey, then Messages while open, else nothing. */
export function reminder(list: readonly Step[]): "setup" | "passkey" | "messages" | null {
  if (requiredLeft(list)) return "setup";
  if (list.some((step) => step.id === "confirmations" && step.state !== "done")) return "passkey";
  return list.some((step) => step.id === "messages" && step.state !== "done") ? "messages" : null;
}
