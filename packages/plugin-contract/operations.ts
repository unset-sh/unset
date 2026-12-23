// What a plugin may ask its member to grant: the Core operations it calls, and the events Core runs it for, each a
// lexicon in packages/lexicons/lexicons/sh/unset/plugin. generated.ts holds what the lexicons decide (names, grants, inputs, types);
// this file adds the sentence the member is asked to agree to.
import { sh } from "@unset-sh/lexicons";
import { CALLS, EVENTS, GRANTS, type OperationTypes } from "./generated.ts";

const lex = sh.unset.plugin;

/** The Core contract this build offers; a manifest names the range of versions it runs on. */
export const CORE_VERSION = "2.4.0";

/** What Core allows one plugin, the same for every plugin; Core enforces each. */
export const LIMITS = {
  /** How long one run may take, in milliseconds. */
  runMs: 10_000,
  /** Core calls one run may make. */
  callsPerRun: 50,
  /** Runs of any plugin one member may have going at once. */
  runsAtOnce: 2,
  /** What one plugin stores for one member, together, as JSON bytes. */
  storedBytes: 256 * 1024,
  /** Notices one plugin may send one member in an hour. */
  noticesPerHour: 10,
  /** Bookmarks one plugin may save for one member in an hour. */
  bookmarksPerHour: 30,
} as const;

const OPERATIONS = { ...CALLS, ...EVENTS } as const;

const CONSENT: Readonly<Record<keyof typeof OPERATIONS, string>> = {
  [lex.profile.read.$nsid]: "Read profiles you can see, your own included",
  [lex.storage.read.$nsid]: "Read what it stored for you",
  [lex.storage.write.$nsid]: "Store data for you",
  [lex.settings.read.$nsid]: "Read the options you set for it",
  [lex.notify.$nsid]: "Send you notifications",
  [lex.bookmark.add.$nsid]: "Save things to your bookmarks",
  [lex.bookmark.list.$nsid]: "See the bookmarks it saved",
  [lex.bookmark.remove.$nsid]: "Remove the bookmarks it saved",
  [lex.event.profileChanged.$nsid]: "Run when you change your profile",
};

export type EventName = keyof typeof EVENTS;
export const isEvent = (name: unknown): name is EventName => typeof name === "string" && Object.hasOwn(EVENTS, name);

type Operations = typeof OPERATIONS;
export type OperationName = keyof Operations;
export type GrantOf<O extends OperationName> = Operations[O]["grant"];
export type Grant = (typeof GRANTS)[number];
export { GRANTS, type OperationTypes };

export type Input<O extends OperationName> = OperationTypes[O]["input"];
export type Output<O extends OperationName> = OperationTypes[O]["output"];

/** Every operation and event in the contract. */
export const OPERATION_NAMES = Object.keys(OPERATIONS) as readonly OperationName[];

export const isOperation = (name: unknown): name is OperationName =>
  typeof name === "string" && Object.hasOwn(OPERATIONS, name);

export const grantOf = <O extends OperationName>(operation: O): GrantOf<O> => OPERATIONS[operation].grant;

/** What the member is asked to agree to for an operation, in their words. */
export const consentOf = (operation: OperationName): string => CONSENT[operation];

/** A stored value's key, as the storage lexicons describe it; their schemas hold only its length. */
const STORAGE_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

/** A place in the plugin's page, as the notify and bookmark lexicons describe it, and a notice's replace key. */
const PLACE_HREF = /^[A-Za-z0-9._~/?=&%-]{1,200}$/;
/** A bookmark's record key, as sh.unset.bookmark describes it, and a listing's cursor. */
const BOOKMARK_KEY = /^[a-z2-7]{32}$/;
/** A record's address under a did:plc or did:web authority, as Core's bookmarks accept it. */
const RECORD_URI =
  /^at:\/\/did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]{1,253})\/[a-zA-Z][a-zA-Z0-9-]{0,62}(?:\.[a-zA-Z0-9-]{1,63}){2,}\/[A-Za-z0-9._:~-]{1,512}$/;
const PAGE_CURSOR = /^[0-9]{1,8}$/;
const NOTICE_KEY = /^[A-Za-z0-9._:-]{1,64}$/;
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;

const shaped = (value: string | undefined, shape: RegExp) => value === undefined || shape.test(value);

/** A call's input as its lexicon allows it, or null. */
export const parseInput = <O extends OperationName>(operation: O, input: unknown): Input<O> | null => {
  const result = OPERATIONS[operation].input.safeParse(input ?? {});
  if (!result.success) return null;
  if (operation === lex.storage.read.$nsid || operation === lex.storage.write.$nsid)
    return STORAGE_KEY.test((result.value as { key: string }).key) ? result.value : null;
  if (operation === lex.notify.$nsid) {
    const notice = result.value as Input<typeof lex.notify.$nsid>;
    const fits = shaped(notice.href, PLACE_HREF) && shaped(notice.dedupeKey, NOTICE_KEY) && shaped(notice.topic, PLAIN);
    return fits ? result.value : null;
  }
  if (operation === lex.bookmark.add.$nsid) {
    const { subject, href } = result.value as Input<typeof lex.bookmark.add.$nsid>;
    const fits =
      (subject === undefined) !== (href === undefined) && shaped(href, PLACE_HREF) && shaped(subject, RECORD_URI);
    return fits ? result.value : null;
  }
  if (operation === lex.bookmark.remove.$nsid)
    return BOOKMARK_KEY.test((result.value as { key: string }).key) ? result.value : null;
  if (operation === lex.bookmark.list.$nsid) {
    const { cursor } = result.value as Input<typeof lex.bookmark.list.$nsid>;
    return shaped(cursor, PAGE_CURSOR) ? result.value : null;
  }
  return result.value;
};

/** Whether `value` is what the operation's lexicon says a success answers; an event answers nothing. */
export const isOutput = (operation: OperationName, value: unknown): boolean =>
  !isEvent(operation) && CALLS[operation].output.safeParse(value).success;
