// Adding a picture from the owner page's editor: the file goes to web's own POST /me/images (routes/(app)/me/images),
// never to backend, which sends it on and answers the draft a save then names (content.ts DraftImage). Every failure
// is a catalog code: the route's own as plain text, or the gate's (a 413, a 429), which answer the same way, and a
// visitor's request is redirected to sign in. The page shows no preview of the file: its CSP allows images from its
// own origin only (vite.config.ts `img-src 'self'`), so a picture added stands in as its file name and size.
// The file leaves the browser without its metadata (@unset-sh/picture-metadata: no GPS position, camera, date or
// author, the pixels untouched) and under a neutral name, so neither the photo's details nor its file name are sent.
import { stripMetadata } from "@unset-sh/picture-metadata";
import { type ErrorCode, isErrorCode, messageOf } from "#lib/errors/index.ts";

/** The most bytes one picture may have (apps/api src/modules/images/model.ts `MAX_UPLOAD_BYTES`): a camera photo. */
export const MAX_PICTURE_BYTES = 30_000_000;

/** The formats backend converts (apps/image-worker src/convert.ts): JPEG, PNG, WebP and AVIF, a still picture each. */
export const PICTURE_TYPES = "image/jpeg,image/png,image/webp,image/avif";

/** A picture added, or why not: what to tell the member, and whether signing in again is the way on. */
export type Uploaded =
  | { readonly ok: true; readonly draft: string; readonly name: string; readonly size: number }
  | { readonly ok: false; readonly message: string; readonly signIn: boolean };

const refused = (code: ErrorCode): Uploaded => ({
  ok: false,
  message: messageOf(code),
  signIn: code === "login.session_ended",
});

/** The gate's codes that say the same as a picture's own. */
const AS_PICTURE: Partial<Record<ErrorCode, ErrorCode>> = {
  "http.payload_too_large": "picture.too_large",
  "service.unavailable": "picture.unavailable",
  "http.deadline": "picture.unavailable",
  "internal.error": "picture.unavailable",
};

/** Why the picture could not be stripped, as the member reads it (the same codes the image worker answers). */
const AS_STRIP_REFUSAL = {
  unsupported: "picture.unsupported",
  animated: "picture.animated",
  unreadable: "picture.unreadable",
} as const satisfies Record<string, ErrorCode>;

/** The draft id in a 201 answer, or null. */
function draftOf(value: unknown): string | null {
  const id = typeof value === "object" && value !== null ? (value as { id?: unknown }).id : undefined;
  return typeof id === "string" && id !== "" ? id : null;
}

/** What web's POST /me/images answered, for `file`. */
export async function uploadedOf(response: Response, file: File): Promise<Uploaded> {
  // Without a session the gate redirects to /login, which a manual-redirect fetch sees as an opaque redirect.
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    return refused("login.session_ended");
  }
  if (response.status === 201) {
    const draft = draftOf(await response.json().catch(() => null));
    return draft === null ? refused("picture.unavailable") : { ok: true, draft, name: file.name, size: file.size };
  }
  const code = (await response.text().catch(() => "")).trim();
  if (!isErrorCode(code)) return refused("picture.unavailable");
  return refused(AS_PICTURE[code] ?? code);
}

/**
 * Sends `file` to `url` (web's POST /me/images) as the form's `picture`, stripped of its metadata. A file over the
 * limit, in another format or whose structure does not parse is refused here, before anything is sent; anything else
 * is backend's to judge.
 */
export async function uploadPicture(file: File, url: string, send: typeof fetch = fetch): Promise<Uploaded> {
  if (file.size > MAX_PICTURE_BYTES) return refused("picture.too_large");
  const read = await file.arrayBuffer().catch(() => null);
  if (read === null) return refused("picture.unreadable");
  const stripped = stripMetadata(new Uint8Array(read));
  if (!stripped.ok) return refused(AS_STRIP_REFUSAL[stripped.reason]);
  const body = new FormData();
  body.append("picture", new File([stripped.bytes], "picture", { type: stripped.type }));
  const response = await send(url, { method: "POST", body, redirect: "manual" }).catch(() => null);
  return response === null ? refused("picture.unavailable") : uploadedOf(response, file);
}

const units = (unit: string, unitDisplay: "short" | "long" = "short") =>
  new Intl.NumberFormat("en", { style: "unit", unit, unitDisplay, maximumFractionDigits: 1 });
const MEGABYTES = units("megabyte");
const KILOBYTES = units("kilobyte");
const BYTES = units("byte", "long");

/** A file's size as the member reads it: "830 kB", "2.4 MB" (decimal units, as the limit's 30 MB is). */
export function fileSize(bytes: number): string {
  if (bytes >= 1_000_000) return MEGABYTES.format(bytes / 1_000_000);
  if (bytes >= 1_000) return KILOBYTES.format(bytes / 1_000);
  return BYTES.format(bytes);
}
