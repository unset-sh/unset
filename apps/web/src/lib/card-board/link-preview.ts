// The article form's autofill: what web's POST /me/link-previews answers for an address, and how it fills the form.
// A field is filled only while it is empty or still holds what the last autofill put there, so nothing the member
// typed is replaced. The picture arrives as bytes from unset's own origin and becomes a File, which the form adds as
// an ordinary upload.
import { type ErrorCode, isErrorCode, messageOf } from "#lib/errors/index.ts";
import type { ArticleFields } from "./content-forms.ts";

export type Preview = {
  readonly title?: string;
  readonly description?: string;
  /** The day the page says it was published, as the date field holds it (YYYY-MM-DD). */
  readonly published?: string;
  readonly picture?: File;
  /** What the page says its picture shows. */
  readonly pictureAlt?: string;
};

export type PreviewRead =
  { readonly ok: true; readonly preview: Preview } | { readonly ok: false; readonly message: string };

/** The fields autofill writes, and what it wrote in each, so a later autofill can tell the member's words from its own. */
export type Filled = Partial<Record<"title" | "description" | "published", string>>;

const refused = (code: ErrorCode): PreviewRead => ({
  ok: false,
  message: messageOf(code),
});

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

function pictureOf(value: unknown): { picture?: File; pictureAlt?: string } {
  if (typeof value !== "object" || value === null) return {};
  const { type, data, alt } = value as {
    type?: unknown;
    data?: unknown;
    alt?: unknown;
  };
  if (typeof type !== "string" || typeof data !== "string" || data === "") return {};
  try {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const pictureAlt = text(alt);
    return {
      picture: new File([bytes], "Picture from the article", { type }),
      ...(pictureAlt === undefined ? {} : { pictureAlt }),
    };
  } catch {
    return {};
  }
}

/** The day of an RFC 3339 time, as the date field holds it. */
function dayOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString().slice(0, 10);
}

/** Whether `address` is one autofill can read: an https URL. */
export const readable = (address: string): boolean =>
  URL.canParse(address.trim()) && new URL(address.trim()).protocol === "https:";

/** Asks `url` (web's POST /me/link-previews) what the page at `address` says about itself. */
export async function readPreview(address: string, url: string, send: typeof fetch = fetch): Promise<PreviewRead> {
  const body = new FormData();
  body.append("address", address.trim());
  const response = await send(url, {
    method: "POST",
    body,
    redirect: "manual",
  }).catch(() => null);
  if (response === null) return refused("link.unavailable");
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    return refused("login.session_ended");
  }
  if (!response.ok) {
    const code = (await response.text().catch(() => "")).trim();
    return refused(isErrorCode(code) ? code : "link.unavailable");
  }
  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (answer === null) return refused("link.unavailable");
  const title = text(answer.title);
  const description = text(answer.description);
  const published = dayOf(answer.publishedAt);
  return {
    ok: true,
    preview: {
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      ...(published === undefined ? {} : { published }),
      ...pictureOf(answer.picture),
    },
  };
}

/** The form's fields with the preview written into each that is empty or still holds the last autofill, and what was written. */
export function fillFrom(
  fields: ArticleFields,
  preview: Preview,
  filled: Filled,
): { readonly fields: ArticleFields; readonly filled: Filled } {
  const next = { ...fields };
  const wrote: Filled = {};
  for (const key of ["title", "description", "published"] as const) {
    const value = preview[key];
    const current = fields[key].trim();
    if (value === undefined || !(current === "" || current === filled[key])) continue;
    next[key] = value;
    wrote[key] = value;
  }
  return { fields: next, filled: wrote };
}
