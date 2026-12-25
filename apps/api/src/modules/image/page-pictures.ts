// Card pictures another app may have written, screened before they are served, by the same code and verdicts as avatars
// (found-pictures.ts). A page has many, and the image worker has one turn for reading, so one that got none is not shown
// yet and a job screens it: it reads the file again, as whoever asked may, within a count for each member and one for all.
import { createOneEach } from "../../shared/http/places.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type {
  CommunityImagesPort,
  FoundPictureScreen,
  PagePictureScreen,
  PictureAt,
  ScreenCounts,
} from "./contracts.ts";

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

/** Pictures the job reads at once in an API process, each of another member and from another server. */
export const SCREENS_AT_ONCE = 4;

/**
 * The job's run. `busy` while its member, or their server, has another picture being read, so that a slow one holds up
 * only its own. Every try counts, but one the image worker had no turn for. Throws while the picture has no turn or its
 * server does not answer, so the queue tries it again; past the count it waits for a later view.
 */
export function screenLater(deps: {
  readonly read: (at: PictureAt) => ReturnType<CommunityImagesPort>;
  readonly screen: FoundPictureScreen;
  readonly counts: ScreenCounts;
  /** The host that keeps this member's data; undefined when it cannot be told. */
  readonly serverOf: (member: Did) => Promise<string | undefined>;
  readonly limited: (whose: "account" | "all") => void;
}) {
  const [oneMember, oneServer] = [createOneEach(), createOneEach()];

  async function screenOne(at: PictureAt, member: Did, signal: AbortSignal): Promise<void> {
    const counted = await deps.counts.start(member);
    if (typeof counted === "string") return deps.limited(counted);
    const file = await deps.read(at);
    signal.throwIfAborted();
    const shown = file.ok ? await deps.screen(file.bytes, at.owner) : file;
    if (shown.ok || shown.reason !== "unavailable") return;
    if ("noTurn" in shown && shown.noTurn) await counted.giveBack();
    throw new Error("the picture was not screened yet");
  }

  return async (id: string, signal: AbortSignal): Promise<void | "busy"> => {
    const at = pictureOf(id);
    if (at === undefined) return;
    // A tab is read with its reader's own server, so it is theirs to wait for, not the community's.
    const member = (at.store === "tab" ? at.viewer : undefined) ?? at.owner;
    const turn = await oneMember(member, async () => {
      const server = await deps.serverOf(member);
      const work = async () => ({ ok: true as const, value: await screenOne(at, member, signal) });
      return server === undefined ? work() : oneServer(server, work);
    });
    if (!turn.ok) return "busy";
  };
}
