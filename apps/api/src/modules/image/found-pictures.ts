// The known-abuse screen for pictures unset did not make, avatars and those on cards: one another app wrote is matched against the same list as an
// upload (safety.ts), by the hashes the image worker answers when it converts it. A match is not shown and unset's
// moderators are told, once for each account and file. No evidence is sealed: the picture was not sent to unset, and
// all that is known of the request is who looks at it. See docs/domains.md.
import { createHash } from "node:crypto";
import { stripMetadata } from "@unset-sh/picture-metadata";
import type { Did } from "../../shared/identity/index.ts";
import { isWebp } from "../../shared/records/image.ts";
import type { FoundPictureScreen } from "./contracts.ts";
import { type HeldList, type MatchFlag, nearestMatch } from "./safety.ts";
import type { CheckVerdicts } from "./served.ts";
import type { AvatarConverter } from "./upload.ts";

type Shown = Awaited<ReturnType<FoundPictureScreen>>;

/** The key of the screen's verdict on one account's file. */
export const screenedFile = (account: Did, bytes: Uint8Array) =>
  createHash("sha256").update(`${account} `).update(bytes).digest("hex");

export function createFoundPictures(deps: {
  /** Without a list nothing is shown, as nothing is uploaded; an empty one, on test origins, matches nothing. */
  readonly list: HeldList | undefined;
  readonly convert: AvatarConverter | undefined;
  readonly flag: MatchFlag | undefined;
  /** Verdicts already given, by `screenedFile`; without one, or when it cannot answer, the file is screened again. */
  readonly verdicts: CheckVerdicts | undefined;
  readonly matched?: (flagged: boolean) => void;
}): FoundPictureScreen {
  const { list, convert, flag, verdicts } = deps;
  const running = new Map<string, Promise<Shown>>();

  async function screened(list: HeldList, bytes: Uint8Array, account: Did, key: string): Promise<Shown> {
    const stripped = isWebp(bytes) ? stripMetadata(bytes) : undefined;
    if (stripped?.ok === false) return { ok: false, reason: "failed" };
    // The store logs its own failures; a miss only screens the file again.
    // ast-grep-ignore: no-silent-catch
    const known = await verdicts?.get(key).catch(() => undefined);
    if (known === "refused") return { ok: false, reason: "not_found" };
    if (stripped !== undefined && (known === "clear" || list.size === 0)) return { ok: true, bytes: stripped.bytes };
    if (convert === undefined) return { ok: false, reason: stripped === undefined ? "failed" : "unavailable" };
    const converted = await convert(stripped?.bytes ?? bytes, account);
    if (!converted.ok) {
      const later = converted.code === "busy" || converted.code === "unavailable";
      return { ok: false, reason: later ? "unavailable" : "failed" };
    }
    if (nearestMatch(list, converted.pdqs) === undefined) {
      // ast-grep-ignore: no-silent-catch
      await verdicts?.set(key, "clear").catch(() => undefined);
      return { ok: true, bytes: stripped?.bytes ?? converted.image.webp };
    }
    const flagged = await (flag?.(account) ?? Promise.resolve(undefined)).then(
      (answer) => answer === "filed",
      () => false,
    );
    deps.matched?.(flagged);
    // Kept only once the moderators know, so a report that failed is tried again at the next read.
    // ast-grep-ignore: no-silent-catch
    if (flagged || flag === undefined) await verdicts?.set(key, "refused").catch(() => undefined);
    return { ok: false, reason: "not_found" };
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
