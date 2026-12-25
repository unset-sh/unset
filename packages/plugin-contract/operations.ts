// What a plugin may ask its member to grant: the Core operations it calls, and the events Core runs it for. Each is a
// lexicon in packages/lexicons/lexicons/sh/unset/plugin, and a plugin can use it only once it has a row here.
import { sh } from "@unset-sh/lexicons";

const lex = sh.unset.plugin;

/** The Core contract this build offers; a manifest names the range of versions it runs on. */
export const CORE_VERSION = "3.0.0";

/** What Core allows one plugin, the same for every plugin; Core enforces each. */
export const LIMITS = {
  /** How long one run may take, in milliseconds. */
  runMs: 10_000,
  /** Core calls one run may make. */
  callsPerRun: 50,
  /** Runs of any plugin one member may have going at once; another waits a moment for its turn. */
  runsAtOnce: 1,
  /** What one plugin stores for one member, together, as JSON bytes. */
  storedBytes: 256 * 1024,
  /** Notices one plugin may send one member in an hour. */
  noticesPerHour: 10,
  /** Bookmarks one plugin may save for one member in an hour. */
  bookmarksPerHour: 30,
} as const;

/** Reads a value as a lexicon describes it. */
type Schema = { parse(value: unknown): unknown };
/** The permission a call or an event needs, the sentence the member agrees to, and what its lexicon says it takes. */
type Granted = { readonly grant: string; readonly consent: string; readonly input: Schema };

const CALLS = {
  [lex.bookmark.add.$nsid]: {
    grant: "bookmark_add",
    consent: "Save things to your bookmarks",
    input: lex.bookmark.add.$input.schema,
    output: lex.bookmark.add.$output.schema,
  },
  [lex.notify.$nsid]: {
    grant: "notify",
    consent: "Send you notifications",
    input: lex.notify.$input.schema,
    output: lex.notify.$output.schema,
  },
  [lex.profile.read.$nsid]: {
    grant: "profile_read",
    consent: "Read profiles you can see, your own included",
    input: lex.profile.read.$params,
    output: lex.profile.read.$output.schema,
  },
  [lex.settings.read.$nsid]: {
    grant: "settings_read",
    consent: "Read the options you set for it",
    input: lex.settings.read.$params,
    output: lex.settings.read.$output.schema,
  },
  [lex.storage.read.$nsid]: {
    grant: "storage_read",
    consent: "Read what it stored for you",
    input: lex.storage.read.$params,
    output: lex.storage.read.$output.schema,
  },
  [lex.storage.write.$nsid]: {
    grant: "storage_write",
    consent: "Store data for you",
    input: lex.storage.write.$input.schema,
    output: lex.storage.write.$output.schema,
  },
} as const satisfies Readonly<Record<string, Granted & { readonly output: Schema }>>;

const EVENTS = {
  [lex.event.profileChanged.$nsid]: {
    grant: "event_profile_changed",
    consent: "Run when you change your profile",
    input: lex.event.profileChanged.main,
  },
} as const satisfies Readonly<Record<string, Granted>>;

/** Exported for the test that holds each row to its lexicon; index.ts does not offer it. */
export const OPERATIONS = { ...CALLS, ...EVENTS } as const;

export type EventName = keyof typeof EVENTS;
export const isEvent = (name: unknown): name is EventName => typeof name === "string" && Object.hasOwn(EVENTS, name);

type Operations = typeof OPERATIONS;
export type OperationName = keyof Operations;
export type GrantOf<O extends OperationName> = Operations[O]["grant"];
export type Grant = GrantOf<OperationName>;

export const GRANTS = [
  "bookmark_add",
  "event_profile_changed",
  "notify",
  "profile_read",
  "settings_read",
  "storage_read",
  "storage_write",
] as const satisfies readonly Grant[];

/** What each call takes and answers, and what each event brings. */
export type OperationTypes = {
  [O in OperationName]: {
    input: ReturnType<Operations[O]["input"]["parse"]>;
    output: Operations[O] extends { readonly output: infer S extends Schema } ? ReturnType<S["parse"]> : never;
  };
};

export type Input<O extends OperationName> = OperationTypes[O]["input"];
export type Output<O extends OperationName> = OperationTypes[O]["output"];

/** Every operation and event in the contract. */
export const OPERATION_NAMES = Object.keys(OPERATIONS) as readonly OperationName[];

export const isOperation = (name: unknown): name is OperationName =>
  typeof name === "string" && Object.hasOwn(OPERATIONS, name);

export const grantOf = <O extends OperationName>(operation: O): GrantOf<O> => OPERATIONS[operation].grant;

/** What the member is asked to agree to for an operation, in their words. */
export const consentOf = (operation: OperationName): string => OPERATIONS[operation].consent;

/** A stored value's key, as the storage lexicons describe it; their schemas hold only its length. */
const STORAGE_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

/** A place in the plugin's page, as the notify lexicon describes it, and a notice's replace key. */
const PLACE_HREF = /^[A-Za-z0-9._~/?=&%-]{1,200}$/;
/** How the addresses Core's bookmarks take begin; Core reads the rest of each too. */
const SAVED_URI = /^(?:at:\/\/did:|at:space\/did:|https?:\/\/)\S+$/;
const NOTICE_KEY = /^[A-Za-z0-9._:-]{1,64}$/;
/** A notice's text and topic: one line, not empty. */
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;

const shaped = (value: string | undefined, shape: RegExp) => value === undefined || shape.test(value);

/** A call's input as its lexicon allows it, or null. */
export const parseInput = <O extends OperationName>(operation: O, input: unknown): Input<O> | null => {
  const result = OPERATIONS[operation].input.safeParse(input ?? {});
  if (!result.success) return null;
  const value = result.value as Input<O>;
  if (operation === lex.storage.read.$nsid || operation === lex.storage.write.$nsid)
    return STORAGE_KEY.test((value as { key: string }).key) ? value : null;
  if (operation === lex.notify.$nsid) {
    const notice = value as Input<typeof lex.notify.$nsid>;
    const fits =
      PLAIN.test(notice.text) &&
      shaped(notice.topic, PLAIN) &&
      shaped(notice.href, PLACE_HREF) &&
      shaped(notice.dedupeKey, NOTICE_KEY);
    return fits ? value : null;
  }
  if (operation === lex.bookmark.add.$nsid)
    return SAVED_URI.test((value as Input<typeof lex.bookmark.add.$nsid>).subject) ? value : null;
  return value;
};

/** Whether `value` is what the operation's lexicon says a success answers; an event answers nothing. */
export const isOutput = (operation: OperationName, value: unknown): boolean =>
  !isEvent(operation) && CALLS[operation].output.safeParse(value).success;
