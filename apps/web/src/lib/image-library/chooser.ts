// What the library picker reads: the chosen library's pictures, and one of them opened as a file to add. The picker
// shows one library at a time, so an answer that arrives after another library was chosen is dropped.
import { resolve } from "$app/paths";
import { isErrorCode, messageOf } from "#lib/errors/index.ts";
import type { PictureLibrary } from "./libraries.ts";
import { LibraryFile } from "./upload.ts";

export type Listed = { file: string; width: number; height: number; rkey: string; cid: string; private: boolean };

/** A library's pictures as its list answered, drawn through /images with its DID. */
export type Shown = { readonly library: PictureLibrary; readonly did: string; readonly pictures: readonly Listed[] };

export type Problem = { readonly problem: string };

export const pictureSrc = (did: string, picture: Listed) =>
  resolve("/images/[did]/[rkey]/[cid]", { did, rkey: picture.rkey, cid: picture.cid });

export class LibraryChooser {
  #chosen: PictureLibrary | null = null;
  readonly #send: (address: string, init?: RequestInit) => Promise<Response>;

  constructor(send: typeof fetch = fetch) {
    // Called on its own: a browser's fetch refuses to be called as a method of another object.
    this.#send = (address, init) => send(address, init);
  }

  /** Chooses `library` and reads its pictures; null when another was chosen before it answered. */
  async list(library: PictureLibrary): Promise<Shown | Problem | null> {
    this.#chosen = library;
    const response = await this.#send(library.list, { redirect: "manual" }).catch(() => null);
    const code = response?.ok === false ? (await response.text().catch(() => "")).trim() : "";
    const body =
      response?.ok === true
        ? ((await response.json().catch(() => null)) as { did: string; pictures: Listed[] } | null)
        : null;
    if (this.#chosen !== library) return null;
    if (body === null) return { problem: messageOf(isErrorCode(code) ? code : "pictures.unavailable") };
    return { library, did: body.did, pictures: body.pictures };
  }

  /**
   * Opens one of the shown pictures as the file to add: a draft of its record for one of the member's own, otherwise a
   * new upload. Null when another library was chosen before it answered.
   */
  async open(shown: Shown, picture: Listed): Promise<File | Problem | null> {
    const response = await this.#send(pictureSrc(shown.did, picture)).catch(() => null);
    const blob = response?.ok === true ? await response.blob().catch(() => null) : null;
    const code = response?.status === 403 ? (await response.text().catch(() => "")).trim() : "";
    if (this.#chosen !== shown.library) return null;
    if (blob === null) return { problem: messageOf(isErrorCode(code) ? code : "picture.unavailable") };
    return shown.library.own
      ? new LibraryFile(blob, { rkey: picture.rkey, cid: picture.cid })
      : new File([blob], "Picture from this page", { type: "image/webp" });
  }
}
