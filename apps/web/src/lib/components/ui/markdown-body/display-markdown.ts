/** An absolute http(s) URL. Anything else is not a link. */
export function httpHref(href: string): string | undefined {
  if (href.trim() !== href) return undefined;
  try {
    const url = new URL(href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** A picture is its description. Fenced samples keep their picture syntax. */
export function hidePictureAddresses(markdown: string): string {
  const parts = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);
  return parts
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(/!\[([^[\]]*)\]\([^)]*\)/g, "$1").replace(/!\[([^[\]]*)\]\[[^\]]*\]/g, "$1"),
    )
    .join("");
}
