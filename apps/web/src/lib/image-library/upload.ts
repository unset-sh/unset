// Adding a picture to the member's image library (sh.unset.embed.image), from a card or the avatar picker: the file
// goes to web's own POST /me/images (routes/(app)/me/images), never to backend, which sends it on and answers the
// draft a save then names (card-board/content.ts DraftImage). Every failure
// is a catalog code: the route's own as plain text, or the gate's (a 413, a 429), which answer the same way, and a
// visitor's request is redirected to sign in. The page shows no preview of the file: its CSP allows images from its
// own origin only (vite.config.ts `img-src 'self'`), so a picture added stands in as its file name and size.
// The file leaves the browser without its metadata (@unset-sh/picture-metadata: no GPS position, camera, date or
// author, the pixels untouched) and under a neutral name, so neither the photo's details nor its file name are sent.
import { stripMetadata } from "@unset-sh/picture-metadata";
import { type ErrorCode, isErrorCode, messageOf } from "#lib/errors/index.ts";
import { MAX_PICTURE_BYTES } from "./picture-limit.ts";

/** The formats backend converts (apps/image-worker src/convert.ts): JPEG, PNG, WebP and AVIF, a still picture each. */
export const PICTURE_TYPES = "image/jpeg,image/png,image/webp,image/avif";

/**
 * The file a draft was added from, and the stored file's pixel size (the draft answer's), which a crop is exact to.
 * The crop editor draws the file itself: the page's CSP allows no blob: image.
 */
export type UploadedFile = {
  readonly file: File;
  readonly name: string;
  readonly size: number;
  readonly width: number;
  readonly height: number;
};

/** A picture added, or why not: what to tell the member, and whether signing in again is the way on. */
export type Uploaded =
  | ({ readonly ok: true; readonly draft: string } & UploadedFile)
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

/** The draft id and pixel size in a 201 answer, or null. */
function draftOf(value: unknown): { id: string; width: number; height: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, width, height } = value as { id?: unknown; width?: unknown; height?: unknown };
  const isSize = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
  return typeof id === "string" && id !== "" && isSize(width) && isSize(height) ? { id, width, height } : null;
}

/** What web's POST /me/images answered, for `file`. */
export async function uploadedOf(response: Response, file: File): Promise<Uploaded> {
  // Without a session the gate redirects to /login, which a manual-redirect fetch sees as an opaque redirect.
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    return refused("login.session_ended");
  }
  if (response.status === 201) {
    const draft = draftOf(await response.json().catch(() => null));
    if (draft === null) return refused("picture.unavailable");
    const { id, width, height } = draft;
    return { ok: true, draft: id, file, name: file.name, size: file.size, width, height };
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

/**
 * A picture from the member's own pictures (/me/pictures): its stored WebP, which the crop editor draws as it draws an
 * added file, and the library image record a draft is made of instead of uploading it again.
 */
export class LibraryFile extends File {
  constructor(
    bytes: Blob,
    readonly record: { readonly rkey: string; readonly cid: string },
  ) {
    super([bytes], "Picture from your pictures", { type: "image/webp" });
  }
}

/**
 * A draft of `file`'s library record, from `url` (web's POST /me/pictures/library), answered as an upload's is: the
 * same file, not sent again, so a save reuses its record.
 */
export async function reusePicture(file: LibraryFile, url: string, send: typeof fetch = fetch): Promise<Uploaded> {
  const body = new FormData();
  body.append("rkey", file.record.rkey);
  body.append("cid", file.record.cid);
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
