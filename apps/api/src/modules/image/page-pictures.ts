// Card pictures another app may have written, screened before they are served, by the same code and verdicts as avatars
// (found-pictures.ts). A page has many, and the image worker has one turn for reading, so one that got none is not shown
// yet and a job screens it: it reads the file again, as whoever asked may, within a count for each account and one for all.
import { parseDid } from "../../shared/identity/index.ts";
import type { FoundPictureScreen, LibraryImagesPort, PagePictureScreen, PictureAt, ScreenCounts } from "./contracts.ts";

/** A job's id: the picture's place, with the reader only for a tab, whose host decides who reads it. */
const idOf = (at: PictureAt) =>
  [at.store, at.owner, at.rkey, at.cid, ...(at.store === "tab" && at.viewer !== undefined ? [at.viewer] : [])].join(
    " ",
  );

function pictureOf(id: string): PictureAt | undefined {
  const [store, did = "", rkey = "", cid = "", reader] = id.split(" ");
  const owner = parseDid(did);
  if (owner === null) return undefined;
  if (store === "repo" || store === "space") return { store, owner, rkey, cid };
  return store === "tab" ? { store, owner, rkey, cid, viewer: parseDid(reader ?? "") ?? undefined } : undefined;
}

export const createPagePictureScreen =
  (screen: FoundPictureScreen, later: ((id: string) => Promise<void>) | undefined): PagePictureScreen =>
  async (bytes, at) => {
    const shown = await screen(bytes, at.owner);
    // A queue that is away only means the next view asks again; the wiring logs it.
    // ast-grep-ignore: no-silent-catch
    if (!shown.ok && shown.reason === "unavailable") await later?.(idOf(at)).catch(() => undefined);
    return shown;
  };

/** The job's run: throws while the picture has no turn or its server does not answer, so the queue tries it again. */
export const screenLater =
  (deps: {
    readonly read: (at: PictureAt) => ReturnType<LibraryImagesPort["read"]>;
    readonly screen: FoundPictureScreen;
    readonly counts: ScreenCounts;
    readonly limited: (whose: "account" | "all") => void;
  }) =>
  async (id: string, signal: AbortSignal): Promise<void> => {
    const at = pictureOf(id);
    if (at === undefined) return;
    const counted = await deps.counts.start(at.owner);
    if (typeof counted === "string") return deps.limited(counted);
    const file = await deps.read(at);
    signal.throwIfAborted();
    const shown = file.ok ? await deps.screen(file.bytes, at.owner) : file;
    if (shown.ok || shown.reason !== "unavailable") return;
    await counted.giveBack();
    throw new Error("the picture was not screened yet");
  };
