// What a plugin may ask its member to grant: the Core operations it calls, and the events Core runs it for. Each is a
// lexicon (lexicons/sh/unset/plugin), never changed once released, with the grant it needs from the member and the
// sentence the member is asked to agree to.
import { sh } from "@unset-sh/lexicons";

const lex = sh.unset.plugin;

/** The Core contract this build offers; a manifest names the range of versions it runs on. */
export const CORE_VERSION = "2.3.0";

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
} as const;

const OPERATIONS = {
  [lex.profile.read.$nsid]: {
    grant: "profile_read",
    consent: "Read profiles you can see, your own included",
    input: lex.profile.read.$params,
  },
  [lex.storage.read.$nsid]: {
    grant: "storage_read",
    consent: "Read what it stored for you",
    input: lex.storage.read.$params,
  },
  [lex.storage.write.$nsid]: {
    grant: "storage_write",
    consent: "Store data for you",
    input: lex.storage.write.$input.schema,
  },
  [lex.settings.read.$nsid]: {
    grant: "settings_read",
    consent: "Read the options you set for it",
    input: lex.settings.read.$params,
  },
  [lex.notify.$nsid]: {
    grant: "notify",
    consent: "Send you notifications",
    input: lex.notify.$input.schema,
  },
  [lex.event.hourly.$nsid]: {
    grant: "run_hourly",
    consent: "Run on its own about once an hour, while you're away",
    input: lex.event.hourly.main,
  },
  [lex.event.daily.$nsid]: {
    grant: "run_daily",
    consent: "Run on its own about once a day, while you're away",
    input: lex.event.daily.main,
  },
  [lex.event.profileChanged.$nsid]: {
    grant: "on_profile_changed",
    consent: "Run when you change your profile",
    input: lex.event.profileChanged.main,
  },
} as const;

/** The events Core runs a plugin for; a plugin cannot call them. */
const EVENTS = [lex.event.hourly.$nsid, lex.event.daily.$nsid, lex.event.profileChanged.$nsid] as const;
export type EventName = (typeof EVENTS)[number];
export const isEvent = (name: unknown): name is EventName => EVENTS.some((event) => event === name);

type Operations = typeof OPERATIONS;
export type OperationName = keyof Operations;
export type GrantOf<O extends OperationName> = Operations[O]["grant"];
export type Grant = GrantOf<OperationName>;

/** What each operation takes and answers, as its lexicon states them. */
export type OperationTypes = {
  [lex.profile.read.$nsid]: {
    input: sh.unset.plugin.profile.read.$Params;
    output: sh.unset.plugin.profile.read.$OutputBody;
  };
  [lex.storage.read.$nsid]: {
    input: sh.unset.plugin.storage.read.$Params;
    output: sh.unset.plugin.storage.read.$OutputBody;
  };
  [lex.storage.write.$nsid]: {
    input: sh.unset.plugin.storage.write.$InputBody;
    output: undefined;
  };
  [lex.settings.read.$nsid]: {
    input: sh.unset.plugin.settings.read.$Params;
    output: sh.unset.plugin.settings.read.$OutputBody;
  };
  [lex.notify.$nsid]: {
    input: sh.unset.plugin.notify.$InputBody;
    output: undefined;
  };
  [lex.event.hourly.$nsid]: { input: sh.unset.plugin.event.hourly.Main; output: never };
  [lex.event.daily.$nsid]: { input: sh.unset.plugin.event.daily.Main; output: never };
  [lex.event.profileChanged.$nsid]: { input: sh.unset.plugin.event.profileChanged.Main; output: never };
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

/** A notice's place in the plugin's page, and its replace key, as the notify lexicon describes them. */
const NOTICE_HREF = /^[A-Za-z0-9._~/?=&%-]{1,200}$/;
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
    const fits =
      shaped(notice.href, NOTICE_HREF) && shaped(notice.dedupeKey, NOTICE_KEY) && shaped(notice.topic, PLAIN);
    return fits ? result.value : null;
  }
  return result.value;
};
