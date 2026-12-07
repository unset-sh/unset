/**
 * A server-approved same-origin media path. A provider's own URL is an image source only through `remoteSearchImage`,
 * on a field the server fills when the member chose to load pictures from the sites that host them.
 */
export function localSearchImage(path?: string): string | undefined {
  if (
    !path ||
    [...path].some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) ||
    path.includes("\\") ||
    !path.startsWith("/") ||
    path.startsWith("//")
  )
    return undefined;
  const base = "https://media.invalid";
  const url = new URL(path, base);
  return url.origin === base ? `${url.pathname}${url.search}` : undefined;
}

/** A picture on the site that hosts it, which the member chose to load: an https URL with no credentials, or none. */
export function remoteSearchImage(address?: string): string | undefined {
  const url = address === undefined ? null : URL.parse(address);
  return url !== null && url.protocol === "https:" && url.username === "" && url.password === "" ? url.href : undefined;
}

/** The query parameter, set to "show", that loads one results page's pictures from their sites, for "click". */
export const SHOW_PICTURES = "pictures";
