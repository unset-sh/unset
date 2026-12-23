// The known-abuse screen for pictures unset did not make, avatars and those on cards: one another app wrote is matched against the same list as an
// upload (safety.ts), by the hashes the image worker answers when it converts it. A match is not shown and unset's
// moderators are told, once for each account and file. No evidence is sealed: the picture was not sent to unset, and
// all that is known of the request is who looks at it. A WebP is shown stripped, not converted. See docs/domains.md.
import { createHash } from "node:crypto";
import { stripFoundWebp } from "@unset-sh/picture-metadata";
import type { Did } from "../../shared/identity/index.ts";
import { isWebp } from "../../shared/records/image.ts";
import type { FoundPictureScreen, PictureHashes } from "./contracts.ts";
import { type HeldList, type MatchFlag, nearestMatch, type Pdq } from "./safety.ts";
import type { CheckVerdicts } from "./served.ts";
import type { AvatarConverter } from "./upload.ts";

type Shown = Awaited<ReturnType<FoundPictureScreen>>;

/** A file's SHA-256, as its CID holds it: the key of its hashes, whoever has it. */
export const fileKey = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The key of the screen's verdict on one account's file. */
const screenedFile = (account: Did, bytes: Uint8Array) =>
  createHash("sha256").update(`${account} `).update(bytes).digest("hex");

export function createFoundPictures(deps: {
  /** Without a list nothing is shown, as nothing is uploaded; an empty one, on test origins, matches nothing. */
  readonly list: HeldList | undefined;
  readonly convert: AvatarConverter | undefined;
  readonly flag: MatchFlag | undefined;
  /** Verdicts already given, by `screenedFile`; without one, or when it cannot answer, the file is screened again. */
  readonly verdicts: CheckVerdicts | undefined;
  /** The hashes of files cleared before; without them, or when they cannot answer, the file is hashed again. */
  readonly hashes: PictureHashes | undefined;
  readonly matched?: (flagged: boolean) => void;
}): FoundPictureScreen {
  const { list, convert, flag, verdicts, hashes } = deps;
  const running = new Map<string, Promise<Shown>>();

  /** The hashes of a WebP that was cleared before, by whichever list. */
  const hashesOf = async (webp: Uint8Array) => {
    // The store logs its own failures; a miss only hashes the file again.
    // ast-grep-ignore: no-silent-catch
    return hashes?.get(fileKey(webp)).catch(() => undefined);
  };

  async function screened(list: HeldList, bytes: Uint8Array, account: Did, key: string): Promise<Shown> {
    const stripped = isWebp(bytes) ? stripFoundWebp(bytes) : undefined;
    if (stripped?.ok === false) return { ok: false, reason: "failed" };
    // ast-grep-ignore: no-silent-catch
    const known = await verdicts?.get(key).catch(() => undefined);
    if (known === "refused") return { ok: false, reason: "not_found" };
    if (stripped !== undefined && (known === "clear" || list.size === 0)) return { ok: true, bytes: stripped.bytes };
    const kept = stripped === undefined ? undefined : await hashesOf(bytes);
    if (stripped !== undefined && kept !== undefined) {
      return (await matches(list, kept, account, key))
        ? { ok: false, reason: "not_found" }
        : { ok: true, bytes: stripped.bytes };
    }
    if (convert === undefined) return { ok: false, reason: stripped === undefined ? "failed" : "unavailable" };
    const converted = await convert(stripped?.bytes ?? bytes, account);
    if (!converted.ok) {
      if (converted.code === "busy") return { ok: false, reason: "unavailable", noTurn: true };
      return { ok: false, reason: converted.code === "unavailable" ? "unavailable" : "failed" };
    }
    if (await matches(list, converted.pdqs, account, key)) return { ok: false, reason: "not_found" };
    if (stripped === undefined) return { ok: true, bytes: converted.image.webp };
    // ast-grep-ignore: no-silent-catch
    await hashes?.keep(fileKey(bytes), converted.pdqs).catch(() => undefined);
    return { ok: true, bytes: stripped.bytes };
  }

  /** Whether the list has one of `pdqs`: then the moderators are told. The verdict is kept in the cache. */
  async function matches(list: HeldList, pdqs: readonly Pdq[], account: Did, key: string): Promise<boolean> {
    if (nearestMatch(list, pdqs) === undefined) {
      // ast-grep-ignore: no-silent-catch
      await verdicts?.set(key, "clear").catch(() => undefined);
      return false;
    }
    const flagged = await (flag?.(account) ?? Promise.resolve(undefined)).then(
      (answer) => answer === "filed",
      () => false,
    );
    deps.matched?.(flagged);
    // Kept only once the moderators know, so a report that failed is tried again at the next read.
    // ast-grep-ignore: no-silent-catch
    if (flagged || flag === undefined) await verdicts?.set(key, "refused").catch(() => undefined);
    return true;
  }

  return (bytes, account) => {
    if (list === undefined) return Promise.resolve({ ok: false, reason: "unavailable" });
    const key = screenedFile(account, bytes);
    let work = running.get(key);
    if (work === undefined) {
      work = screened(list, bytes, account, key).finally(() => running.delete(key));
      running.set(key, work);
    }
    return work;
  };
}
