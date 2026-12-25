// The ports every graph step shares, with the inbox reader that drops records off their lexicon, and `tell`.
import { fromJson, sh } from "@unset-sh/lexicons";
import type { Did } from "../../shared/identity/index.ts";
import type { TakenBack } from "../../shared/notifications.ts";
import type { AdmittingList, Ended } from "./contracts.ts";
import { blockEnded, lostFollowers } from "./ended.ts";
import { createHandshake } from "./handshake.ts";
import {
  BLOCK,
  every,
  fail,
  FRIEND_REQUEST,
  type INBOX,
  MUTE,
  NOTICE,
  OK,
  REQUEST,
  RESPONSE,
  TELL_REASONS,
  type GraphPorts,
  type Outcome,
  type SpaceReading,
  type TellReason,
} from "./types.ts";

const lex = sh.unset.graph;

const INBOX_LEXICONS: Readonly<Record<string, { $safeParse(value: unknown): { success: boolean } }>> = {
  [FRIEND_REQUEST]: lex.friendRequest,
  [NOTICE]: lex.notice,
  [REQUEST]: sh.unset.friendship.request,
  [RESPONSE]: sh.unset.friendship.response,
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

/** `reader`, with a record off its lexicon read as absent and left out of a listing. */
const lexicalReader = (reader: SpaceReading): SpaceReading => ({
  ...reader,
  async read(viewer, space, repo, collection, rkey, left) {
    const read = await reader.read(viewer, space, repo, collection, rkey, left);
    return !read.ok || lexical(collection, read.value) ? read : { ok: false, reason: "not_found" };
  },
  async list(viewer, space, repo, collection, left) {
    const listed = await reader.list(viewer, space, repo, collection, left);
    if (!listed.ok) return listed;
    const records = listed.records.filter((record) => lexical(collection, record.value));
    return { ok: true, records, partial: records.length < listed.records.length };
  },
});

/** What two people had ended when a step that lets one of them in began. */
export type Watch = {
  readonly since: string;
  /** Whether neither has ended anything since, finished or not. */
  readonly unchanged: () => Promise<boolean>;
  /**
   * What the member ended before, and settles by what they decide now: it keeps nobody out of that decision, and stands
   * for everyone else until that has let the other person in.
   */
  readonly settles?: Ended;
};

/**
 * What telling someone came to: it is in their list, or was before; it is kept from them on purpose, by what is known of
 * the two; or it cannot be told now, because something could not be read or written.
 */
export type Told = "told" | "kept_back" | "not_now";

export type Context = {
  /** Without the lists: only `admit` puts someone on one. Nor `foreign`, which asks first (`whileActive`). */
  readonly ports: Omit<GraphPorts, "members" | "foreign">;
  readonly own: GraphPorts["own"];
  readonly foreign: GraphPorts["foreign"];
  /** `remove` for the inbox alone, which lets someone write there again: `takeOff` is the way off every other list. */
  readonly members: Omit<GraphPorts["members"], "add" | "remove"> & {
    readonly remove: (
      owner: Did,
      inbox: typeof INBOX,
      people: readonly Did[],
    ) => ReturnType<GraphPorts["members"]["remove"]>;
  };
  readonly ended: GraphPorts["ended"];
  readonly now: () => string;
  readonly reader: SpaceReading;
  readonly handshake: ReturnType<typeof createHandshake>;
  /** A reader for one run that reads many records in one space. */
  readonly visit: () => SpaceReading;
  /** `kept`: the event is on record, and whoever tells of it comes back until this answers something else than "not_now". */
  readonly tell: (
    to: Did,
    reason: TellReason,
    about: Did,
    event: string | undefined,
    how?: { readonly kept: boolean },
  ) => Promise<Told>;
  /** Takes `about`'s friend request `event` out of `to`'s notification list, which `to` or `about` asked for `at`; false when it may be left. */
  readonly untell: (to: Did, about: Did, event: string | undefined, at: string) => Promise<boolean>;
  /** Takes all that either was told about the other out of their notification lists; false when some may be left. */
  readonly untellBoth: (one: Did, other: Did) => Promise<boolean>;
  /** Whether `me` blocked `other`, from the moment they asked for it. */
  readonly blocked: (me: Did, other: Did) => Promise<Outcome<boolean>>;
  readonly watch: (one: Did, other: Did) => Promise<Watch>;
  /**
   * Takes `people` off each of `lists` of `owner`, the only way there is. One that fails does not keep the others from
   * being tried: whoever loses access loses it wherever that can be done, and what failed is answered after that.
   */
  readonly takeOff: (owner: Did, lists: readonly AdmittingList[], people: readonly string[]) => Promise<Outcome>;
  /** The watch from `since` on. */
  readonly watchFrom: (one: Did, other: Did, since: string) => Watch;
  /**
   * Puts `person` on `list` of `owner`, the only way there is. What either ended since `watch` was taken wins: they are
   * not put there, or taken off again, and it fails. A process that dies in between leaves the graph job to do that
   * (`settleAdmissions`), and until then the list counts for nothing here. Nor is anyone let in to someone whose account
   * is inactive, which fails too.
   */
  readonly admit: (owner: Did, person: Did, list: AdmittingList, watch: Watch) => Promise<Outcome>;
  /**
   * `admit` to the followers of `owner`. For a follow just `made` the graph job still looks at the list until what this
   * answers is called, which is once `owner` was told: a process that dies before that leaves it to tell them.
   */
  readonly admitFollower: (
    owner: Did,
    person: Did,
    watch: Watch,
    made: string | undefined,
  ) => Promise<Outcome<() => Promise<unknown>>>;
  /** Who follows `me`, without those whose follow has ended although they are still listed. */
  readonly followers: (me: Did) => Promise<Outcome<readonly string[]>>;
};

/** The records in someone else's inbox that ask them something or say yes. Those that end or refuse are not among them. */
const opens = (collection: string, record: Readonly<Record<string, unknown>>): boolean =>
  collection === REQUEST ||
  collection === FRIEND_REQUEST ||
  (collection === RESPONSE && record.status !== "declined") ||
  (collection === NOTICE && record.kind === "friend-accepted");

/**
 * `foreign`, which asks right before a request or a yes of the member's is written whether their account is active: they
 * may have waited for the lock, or for other people's servers, since it was asked last. One not written fails, so it stays
 * to be sent.
 */
function whileActive({ foreign, active }: Pick<GraphPorts, "foreign" | "active">): GraphPorts["foreign"] {
  const inactive = { ok: false, failure: "failed" } as const;
  return {
    ...foreign,
    create: async (did, space, collection, rkey, record) =>
      opens(collection, record) && !(await active(did))
        ? inactive
        : foreign.create(did, space, collection, rkey, record),
    put: async (did, space, collection, rkey, record) =>
      opens(collection, record) && !(await active(did)) ? inactive : foreign.put(did, space, collection, rkey, record),
  };
}

/**
 * Whether `did` may have records or lists of unset's that an ending still has to reach: anyone known here, and else a
 * member by their profile. A profile that is missing, or that nobody could look up, stops no ending by itself.
 */
export const mayUseUnset = async (
  { knownHere, hasProfile }: Pick<GraphPorts, "knownHere" | "hasProfile">,
  did: Did,
): Promise<boolean> => (await knownHere(did)) || (await hasProfile(did)) !== "no";

export function createContext(ports: GraphPorts): Context {
  const { own, members, ended, now } = ports;
  const foreign = whileActive(ports);
  const { visit } = ports.reader;
  const reader = lexicalReader(ports.reader);

  const takeBack = async (to: Did, reason: TellReason, about: Did, what: TakenBack): Promise<boolean> =>
    // The port logs its own failure.
    (await ports.untell?.(to, reason, about, what).catch(() => false)) !== false;
  /** One whose record has no id to name it is known by its time alone, so what came after `at` stays. */
  const untell: Context["untell"] = async (to, about, event, at) =>
    takeBack(to, "friend_request", about, { event, until: at });
  const untellBoth = async (one: Did, other: Did): Promise<boolean> => {
    const taken = await Promise.all(
      TELL_REASONS.flatMap((reason) => [takeBack(one, reason, other, "all"), takeBack(other, reason, one, "all")]),
    );
    return taken.every(Boolean);
  };

  /** What is unfinished is read first: once it is gone, the record it was about is there. */
  const blocked = async (me: Did, other: Did): Promise<Outcome<boolean>> => {
    if (blockEnded(await ended.between(me, other), me, other)) return { ok: true, value: true };
    const held = await own.get(me, BLOCK, other);
    return held.ok ? { ok: true, value: held.value !== null } : fail(held.failure);
  };

  const takeOff: Context["takeOff"] = (owner, lists, people) =>
    every(
      lists.map(async (list) => {
        const off = await members.remove(owner, list, people);
        return off.ok ? OK : fail(off.failure);
      }),
    );

  const watchFrom = (one: Did, other: Did, since: string): Watch => ({
    since,
    unchanged: async () => (await ended.versions(one, other)) === since,
  });
  const watch = async (one: Did, other: Did) => watchFrom(one, other, await ended.versions(one, other));

  const letIn = async (
    owner: Did,
    person: Did,
    list: AdmittingList,
    { since }: Watch,
    made: string | null,
  ): Promise<Outcome<() => Promise<unknown>>> => {
    const admission = await ended.admitting({ owner, person, list, since, made });
    if (admission === null) return fail("failed");
    // Last before the write.
    if (!(await ports.active(owner))) {
      await admission.takenOff();
      return fail("failed");
    }
    const added = await members.add(owner, list, [person]);
    // It may have landed all the same, so the graph job looks at the list.
    if (!added.ok) return fail(added.failure);
    const settled = !added.value.repeated;
    if (await admission.stands(settled && made === null))
      // The write has landed, so whoever ends this from here on takes them off the list too.
      return { ok: true, value: () => (settled ? admission.takenOff() : Promise.resolve()) };
    const off = await takeOff(owner, [list], [person]);
    if (!off.ok) return off;
    if (settled) await admission.takenOff();
    return fail("failed");
  };
  const admit: Context["admit"] = async (owner, person, list, watching) => {
    const admitted = await letIn(owner, person, list, watching, null);
    return admitted.ok ? OK : admitted;
  };
  const admitFollower: Context["admitFollower"] = (owner, person, watching, made) =>
    letIn(owner, person, "sh.unset.space.followers", watching, made ?? null);

  /** Whether `to` blocked or muted `about`, or `about` blocked `to`; undefined when that cannot be read. */
  const shutOut = async (to: Did, about: Did): Promise<boolean | undefined> => {
    const [shut, left, muted] = await Promise.all([blocked(to, about), blocked(about, to), own.get(to, MUTE, about)]);
    if ((shut.ok && shut.value) || (left.ok && left.value) || (muted.ok && muted.value !== null)) return true;
    return shut.ok && left.ok && muted.ok ? false : undefined;
  };

  /**
   * A pointer in `to`'s notification list, unless `to` muted `about` or either blocked the other: what the inbox hides is
   * never announced. Nor is anything of someone whose account is inactive. What cannot be read sends nothing either, and
   * never fails the step that sent it.
   */
  const tell: Context["tell"] = async (to, reason, about, event, { kept } = { kept: false }) => {
    const untold = async () => ((await takeBack(to, reason, about, { event, until: now() })) ? "kept_back" : "not_now");
    const shut = await shutOut(to, about);
    // An earlier try may have told it, and could not see then that it had to be taken back.
    if (shut === true) return kept ? untold() : "kept_back";
    // The port logs its own failure.
    // ast-grep-ignore: no-silent-catch
    const active = await ports.active(about).catch(() => undefined);
    if (active === false) return "kept_back";
    if (shut === undefined || active === undefined) return "not_now";
    // The port logs its own failure.
    const sent = await ports.tell(to, reason, about, event).then(
      () => true,
      () => false,
    );
    // A block made while it was announced has already taken back what it found, so it is read again.
    const since = await shutOut(to, about);
    if (since === true) return untold();
    if (since === undefined) {
      // Taken back, the event is over for good, so one that is asked about again waits for that answer.
      if (!kept) await untold();
      return "not_now";
    }
    return sent ? "told" : "not_now";
  };
  const followers = async (me: Did): Promise<Outcome<readonly string[]>> => {
    const lost = lostFollowers(await ended.of(me), me);
    const listed = await members.list(me, "sh.unset.space.followers");
    if (!listed.ok) return fail(listed.failure);
    return { ok: true, value: listed.value.filter((did) => !lost.has(did)) };
  };
  return {
    ports,
    own,
    foreign,
    members,
    ended,
    now,
    reader,
    handshake: createHandshake({ ...ports, foreign }),
    visit: () => (visit === undefined ? reader : lexicalReader(visit())),
    tell,
    untell,
    untellBoth,
    blocked,
    takeOff,
    watch,
    watchFrom,
    admit,
    admitFollower,
    followers,
  };
}
