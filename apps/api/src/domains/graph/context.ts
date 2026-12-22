// The ports every graph step shares, with the inbox reader that drops records off their lexicon, and `tell`.
import { fromJson, sh } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import { BLOCK, FOLLOW_REQUEST, FRIEND_REQUEST, MUTE, NOTICE, type GraphPorts, type TellReason } from "./types.ts";

const lex = sh.unset.graph;

const INBOX_LEXICONS: Readonly<Record<string, { $safeParse(value: unknown): { success: boolean } }>> = {
  [FOLLOW_REQUEST]: lex.followRequest,
  [FRIEND_REQUEST]: lex.friendRequest,
  [NOTICE]: lex.notice,
};

/** Whether an inbox record keeps its lexicon. Anyone writes the inbox, so a record that does not is read as absent. */
function lexical(collection: string, value: unknown): boolean {
  const lexicon = INBOX_LEXICONS[collection];
  if (lexicon === undefined || typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    return lexicon.$safeParse(fromJson({ ...value, $type: collection })).success;
  } catch {
    return false;
  }
}

export type Context = {
  readonly ports: GraphPorts;
  readonly own: GraphPorts["own"];
  readonly foreign: GraphPorts["foreign"];
  readonly members: GraphPorts["members"];
  readonly now: () => string;
  readonly reader: GraphPorts["reader"];
  readonly tell: (to: Did, reason: TellReason, about: Did) => Promise<void>;
};

export function createContext(ports: GraphPorts): Context {
  const { own, foreign, members, now } = ports;
  const reader: GraphPorts["reader"] = {
    ...ports.reader,
    async read(viewer, space, repo, collection, rkey, left) {
      const read = await ports.reader.read(viewer, space, repo, collection, rkey, left);
      return !read.ok || lexical(collection, read.value) ? read : { ok: false, reason: "not_found" };
    },
    async list(viewer, space, repo, collection, left) {
      const listed = await ports.reader.list(viewer, space, repo, collection, left);
      return listed.ok
        ? { ok: true, records: listed.records.filter((record) => lexical(collection, record.value)) }
        : listed;
    },
  };

  /**
   * A pointer in `to`'s notification list, unless `to` blocked or muted `about`: what the inbox hides is never
   * announced. A block or mute that cannot be read sends nothing either, and never fails the step that sent it.
   */
  const tell = async (to: Did, reason: TellReason, about: Did) => {
    const [blocked, muted] = await Promise.all([own.get(to, BLOCK, about), own.get(to, MUTE, about)]);
    if (!blocked.ok || !muted.ok || blocked.value !== null || muted.value !== null) return;
    // The port logs its own failure.
    // ast-grep-ignore: no-silent-catch
    await ports.tell(to, reason, about).catch(() => undefined);
  };
  return { ports, own, foreign, members, now, reader, tell };
}
