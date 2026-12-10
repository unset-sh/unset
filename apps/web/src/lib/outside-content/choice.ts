// When content another site serves (a player, a live widget, a frame, a picture not on Unset's own proxy) may load for
// a viewer: the member's "Content from other sites" choice, and the default for anyone without one.

export const OUTSIDE_CHOICES = ["never", "click", "always"] as const;
export type OutsideChoice = (typeof OUTSIDE_CHOICES)[number];

/** A visitor's choice, and a member's when their preferences could not be read. */
export const OUTSIDE_DEFAULT: OutsideChoice = "click";

/** Whether the item at `address` loads now: always; or, on click, once this page view's Load form named it. */
export const outsideLoads = (choice: OutsideChoice, address: string, loaded: string | undefined): boolean =>
  choice === "always" || (choice === "click" && loaded === address);

/** The address a page's `?/outside` answer loaded, from its form data. */
export const loadedOf = (form: unknown): string | undefined => {
  const value = (form as { outside?: unknown } | null)?.outside;
  return typeof value === "string" ? value : undefined;
};

/** The Load form's action on a page at `search`: its own query (a community's tab) kept, any earlier action dropped. */
export const outsideAction = (search: string): string => {
  const kept = search
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => part !== "" && !/^(\/|%2f)/i.test(part));
  return `?${[...kept, "/outside"].join("&")}`;
};
