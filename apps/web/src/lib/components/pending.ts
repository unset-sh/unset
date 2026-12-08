import type { Attachment } from "svelte/attachments";

/** Marks a plain form busy while it submits natively, so a slow save cannot be sent twice; the form still works with no script. */
export const pending: Attachment<HTMLFormElement> = (form) => {
  let submitter: HTMLElement | null = null;
  const busy = (event: SubmitEvent) => {
    if (event.defaultPrevented) return;
    submitter = event.submitter;
    // After the browser has read the submitter's name and value.
    setTimeout(() => {
      form.ariaBusy = "true";
      submitter?.setAttribute("disabled", "");
    });
  };
  // A page restored from the back/forward cache comes back mid-submit.
  const idle = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    form.removeAttribute("aria-busy");
    submitter?.removeAttribute("disabled");
  };
  form.addEventListener("submit", busy);
  window.addEventListener("pageshow", idle);
  return () => {
    form.removeEventListener("submit", busy);
    window.removeEventListener("pageshow", idle);
  };
};
