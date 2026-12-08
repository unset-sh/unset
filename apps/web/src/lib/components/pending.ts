import type { Attachment } from "svelte/attachments";

/** Marks a plain form busy while it submits natively, so a slow save cannot be sent twice; the form still works with no script. */
export const pending: Attachment<HTMLFormElement> = (form) => {
  let submitter: HTMLElement | null = null;
  const busy = (event: SubmitEvent) => {
    submitter = event.submitter;
    // After the browser has read the submitter's name and value, and after SvelteKit's own handler, which
    // prevents a GET form's native submit and navigates in place: then the page stays and nothing is busy.
    setTimeout(() => {
      if (event.defaultPrevented) return;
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
