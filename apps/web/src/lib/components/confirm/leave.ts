// Leaving a page with unsaved changes: the question holds the navigation back, and this says how to carry it on.
export type Held =
  | { type: "popstate"; delta: number; to: { url: URL } | null }
  | { type: "form"; event: SubmitEvent; to: { url: URL } | null }
  | { type: "link" | "goto" | "leave"; to: { url: URL } | null };

export type Resume =
  | { kind: "history"; delta: number }
  | { kind: "form"; form: HTMLFormElement; submitter: HTMLElement | null }
  | { kind: "app"; url: URL }
  | { kind: "document"; url: URL };

/** How to carry on `held` once the member chooses to leave, or null when it led nowhere. */
export function resumeOf(held: Held, origin: string): Resume | null {
  if (held.type === "popstate") return { kind: "history", delta: held.delta };
  if (held.type === "form") {
    const form = held.event.target as HTMLFormElement;
    return { kind: "form", form, submitter: held.event.submitter };
  }
  if (held.to === null) return null;
  return held.to.url.origin === origin ? { kind: "app", url: held.to.url } : { kind: "document", url: held.to.url };
}
