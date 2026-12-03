export { cn } from "cn";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChild<T> = T extends { child?: any } ? Omit<T, "child"> : T;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChildren<T> = T extends { children?: any } ? Omit<T, "children"> : T;
export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>;
export type WithElementRef<T, U extends HTMLElement = HTMLElement> = T & { ref?: U | null };

/**
 * An attachment that sets an element's inline styles through the CSSOM. The web app's CSP refuses style attributes
 * (`style-src-attr`), but not styles set from script, so components set them this way.
 */
export const inlineStyle = (css: string | null | undefined) => (node: HTMLElement) => {
	node.style.cssText = css ?? "";
};
