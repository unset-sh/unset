/** A server-approved same-origin media path. Raw provider URLs are never image sources in the browser. */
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
