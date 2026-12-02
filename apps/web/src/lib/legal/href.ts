// Which links a legal page draws (lib/components/legal/legal-document.svelte).
/** A link a legal page may draw: a path on this site (not `//host` or `/\\host`) or an https URL; else undefined. */
export function legalHref(href: string): string | undefined {
  if (/^\/(?![/\\])/.test(href)) return href;
  try {
    return new URL(href).protocol === "https:" ? href : undefined;
  } catch {
    return undefined;
  }
}
