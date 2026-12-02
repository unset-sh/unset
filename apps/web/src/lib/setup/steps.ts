// The first-run setup roadmap: which steps a member has left, read from what they have saved, never from which pages
// they visited. Required steps come first; Messages is optional and only offered when chat is on. Discovery lives on
// home, not here.
// shortcut: the privacy page has no "saved" signal (no choice reads as public), so it counts as done with the
// profile; give it its own state once GET /me/page/audience tells an unset choice apart.
// shortcut: whether chat's recovery key and passkey are set up lives on unset.cc, so Messages never shows done here;
// read it once the chat door answers that for unset.sh.

export type StepId = "account" | "profile" | "confirmations" | "messages";
export type StepState = "done" | "next" | "to-do" | "optional";

/** A step's page; each is a route and its own path. */
export type StepHref = "/setup/terms" | "/setup/profile" | "/setup/passkey" | "/setup/messages";
export type Step = Readonly<{ id: StepId; title: string; hint: string; href: StepHref; state: StepState }>;

/** What the member has saved, as the roadmap's load reads it. */
export type Saved = Readonly<{ legal: boolean; profile: boolean; passkey: boolean; chat: boolean }>;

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
    if (step.id === "messages") return { ...step, state: "optional" };
    if (done[step.id]) return { ...step, state: "done" };
    const state = nextTaken ? "to-do" : "next";
    nextTaken = true;
    return { ...step, state };
  });
}

/** The first required step left, or null when the required ones are all done. */
export const nextStep = (list: readonly Step[]): Step | null => list.find((step) => step.state === "next") ?? null;

/** Where a page goes once its own step is saved: the next required step, else Messages when offered, else home. */
export function after(saved: Saved): string {
  const list = steps(saved);
  return nextStep(list)?.href ?? list.find((step) => step.id === "messages")?.href ?? "/home";
}
