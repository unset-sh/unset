// The handle syntax (https://atproto.com/specs/handle), the same as `isValidHandle` of @atproto/syntax, which would add its
// whole module to the script every page loads.

/** Labels of letters, digits and inner hyphens, the last starting with a letter, in either case. */
const HANDLE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const MAX = 253;

export const isHandle = (text: string): boolean => text.length <= MAX && HANDLE.test(text);
