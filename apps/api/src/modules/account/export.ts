// A copy of everything unset.sh keeps about a member, for them to download, with each section's source and how long
// it is kept (held.ts). Secrets stay out (session tokens, the authenticator secret and backup codes, sealed grants and
// keys, the chat key copy), and so do sealed picture-safety evidence, the public records in the member's own repo, which
// its own copy holds, and the encrypted chat messages, which are listed as held. Their own records in their spaces are
// read from their PDS with their own grant; a space that can't be read is marked unavailable.
import type { NotificationViewer } from "../notifications/contracts.ts";
import type { HeldPlugin } from "../plugins/contracts.ts";
import { untilStopped } from "../../shared/change-time.ts";
import type { Did } from "../../shared/identity/index.ts";
import { HELD, MISSING, OUTSIDE } from "./held.ts";

export type ExportedSignIn = {
  readonly browser: string;
  readonly thisBrowser: boolean;
  readonly signedInAt: Date;
  readonly lastActiveAt: Date;
  /** IPv4, or an IPv6 address's /64 prefix; null once 30 days have passed. */
  readonly address: string | null;
};

/** What the auth tables keep about the member. */
export type AuthHeld = {
  readonly joinedAt: Date;
  readonly agreed: { readonly terms: string; readonly privacy: string; readonly at: Date } | null;
  readonly emailCheckedAt: Date | null;
  readonly securityEmail: { readonly address: string; readonly verifiedAt: Date | null } | null;
  readonly authenticatorApp: boolean;
  readonly passkeys: readonly {
    readonly name: string | null;
    readonly createdAt: Date | null;
    readonly backedUp: boolean;
  }[];
  /** The agents the member allowed (Better Auth's oauthConsent): the client, what it may do, and when. */
  readonly agentConsents: readonly {
    readonly clientId: string;
    readonly scopes: readonly string[];
    readonly createdAt: Date | null;
    readonly updatedAt: Date | null;
  }[];
};

/** What the application tables keep about the member. */
export type AppHeld = {
  readonly notifications: readonly {
    readonly reason: string;
    readonly topic: string | null;
    readonly text: string | null;
    readonly plugin: string | null;
    readonly createdAt: Date;
    readonly seenAt: Date | null;
  }[];
  /** The events the member was told of in the last 30 days, so none is told twice. */
  readonly notificationEvents: readonly { readonly reason: string; readonly handledAt: Date }[];
  /** The senders whose notifications the member chose about, as last read from their private space. */
  readonly notificationSettings: readonly {
    readonly sender: string;
    readonly show: boolean;
    readonly badge: boolean;
  }[];
  readonly searchAndAi: {
    readonly searchEngines: boolean;
    readonly aiSearch: boolean;
    readonly searchTitle: string | null;
    readonly searchDescription: string | null;
    readonly updatedAt: Date;
  } | null;
  readonly newMemberLimits: { readonly state: string; readonly liftsAt: Date } | null;
  readonly chat: {
    readonly state: string;
    readonly setup: string;
    readonly historyDeletedAt: Date | null;
    readonly keyResetAt: Date | null;
  } | null;
  readonly communities: readonly { readonly group: Did; readonly updatedAt: Date }[];
  /** People the member removed or blocked whose removal their data server has not taken yet (modules/graph/ended.ts). */
  readonly removals: readonly { readonly ended: string; readonly with: Did; readonly askedAt: Date }[];
};

/**
 * The member's own records in one of their spaces, named by its type and key, or `available: false` when some of it could
 * not be read. The type alone names its spaces together: there are none, or not all of them could be found.
 */
export type HeldSpace =
  | {
      readonly space: string;
      readonly available: true;
      readonly records: readonly { readonly collection: string; readonly rkey: string; readonly value: unknown }[];
    }
  | { readonly space: string; readonly available: false };

/** What the chat server holds for the member's Matrix user; the messages themselves are encrypted and not exported. */
export type ChatServerHeld = {
  readonly devices: readonly { readonly name: string | null; readonly lastSeenAt: Date | null }[];
  readonly joinedRooms: number;
};

export type MemberExport = {
  readonly account: { readonly did: Did } & Omit<AuthHeld, "passkeys" | "agentConsents">;
  readonly signIns: readonly ExportedSignIn[];
  readonly passkeys: AuthHeld["passkeys"];
  readonly agentConsents: AuthHeld["agentConsents"];
  readonly plugins: readonly HeldPlugin[];
  readonly spaces: readonly HeldSpace[];
  /** Null without a chat account; `available: false` when the chat server could not be asked. */
  readonly chatServer: ({ readonly available: true } & ChatServerHeld) | { readonly available: false } | null;
  /** What the file leaves out: the parts it should hold that could not be read whole now, and what is never in it. */
  readonly coverage: {
    /** `space` as `spaces` names it; null for a part that is no space. An empty part that was read is not named. */
    readonly incomplete: readonly {
      readonly section: "spaces" | "chatServer";
      readonly space: string | null;
      readonly missing: string;
    }[];
    readonly outside: readonly string[];
  };
  readonly sections: typeof HELD;
} & AppHeld;

/** The member's spaces and the collections they write there (docs/protocol/spaces.md); the chat key copy stays out. */
export const SPACE_COLLECTIONS = {
  "sh.unset.space.private": [
    "sh.unset.actor.page",
    "sh.unset.card",
    "sh.unset.embed.image",
    "sh.unset.preferences",
    "community.lexicon.bookmarks.bookmark",
    "sh.unset.graph.follow",
    "sh.unset.graph.friend",
    "sh.unset.graph.answer",
    "sh.unset.graph.delivery",
    "sh.unset.graph.block",
    "sh.unset.graph.mute",
    "sh.unset.fence",
  ],
  "sh.unset.space.followers": ["sh.unset.actor.page", "sh.unset.card", "sh.unset.embed.image", "sh.unset.fence"],
  "sh.unset.space.friends": ["sh.unset.actor.page", "sh.unset.card", "sh.unset.embed.image", "sh.unset.fence"],
  "sh.unset.space.chosen": ["sh.unset.actor.page", "sh.unset.card", "sh.unset.embed.image", "sh.unset.fence"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** Lists the records `repo` wrote in `space` as `viewer` (libs/atproto/space-reader.ts `list`). */
export type SpaceList = (
  viewer: Did,
  space: string,
  repo: Did,
  collection: string,
  /** What the listing may still take, in memory and in records. */
  left: { memory: number; records: number },
  /** A list that does not say that it ended, or failed after its first page, is not `whole`. */
  clearEnd: true,
) => Promise<
  | {
      readonly ok: true;
      readonly records: readonly { readonly rkey: string; readonly value: unknown }[];
      readonly whole?: false;
    }
  | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
>;

/** The addresses of the member's own spaces of a type, as their PDS names them; not `whole` when it did not name them all. */
export type SpaceFind = (
  did: Did,
  type: keyof typeof SPACE_COLLECTIONS,
) => Promise<{ readonly spaces: readonly string[]; readonly whole: boolean }>;

/** What every listing of one export may take together: a member with full pages in each space stays below a third. */
const exportAllowance = () => ({ memory: 48 * 1024 * 1024, records: 30_000 });

/**
 * How long the member's own spaces are read for one export. What plugins stored is read at the same time and may take as
 * long, so this adds nothing to the whole. The rest of web's 55 seconds is for what comes before and after.
 */
const SPACES_MS = 29_000;

/**
 * Every collection of each of the member's own spaces, two of one type included, read as the member; a space they never made, or a collection with no records, is
 * empty. Every call ends once `stop` aborts or `ms` have passed. A space not read whole by then, or that failed on the
 * way, has what was read of it and beside that an entry that says some is missing; one that no longer lets the member in
 * has that entry alone.
 */
export async function spacesOf(
  find: SpaceFind,
  list: SpaceList,
  did: Did,
  stop: AbortSignal = new AbortController().signal,
  ms = SPACES_MS,
): Promise<HeldSpace[]> {
  const left = exportAllowance();
  const types = Object.keys(SPACE_COLLECTIONS) as (keyof typeof SPACE_COLLECTIONS)[];
  const read = async (type: keyof typeof SPACE_COLLECTIONS, address: string): Promise<HeldSpace[]> => {
    const space = address.slice(`at:space/${did}/`.length);
    const records: { collection: string; rkey: string; value: unknown }[] = [];
    let whole = true;
    for (const collection of SPACE_COLLECTIONS[type] as readonly string[]) {
      // No page fits any more, so none is asked for.
      if (left.memory < 0 || left.records < 0) {
        whole = false;
        break;
      }
      const listed = await list(did, address, did, collection, left, true).catch(
        () => ({ ok: false, reason: "unavailable" }) as const,
      );
      if (listed.ok) {
        // One that the server names without its content would vanish from the file unseen. Null is a value.
        const read = listed.records.filter(({ value }) => value !== undefined);
        records.push(...read.map((record) => ({ collection, ...record })));
        whole &&= listed.whole !== false && read.length === listed.records.length;
      } else if (listed.reason !== "not_found") {
        // Who may no longer read the space keeps nothing read from it before.
        if (listed.reason === "forbidden") records.length = 0;
        whole = false;
        break;
      }
    }
    const held = { space, available: true, records } as const;
    if (whole) return [held];
    return [...(records.length === 0 ? [] : [held]), { space, available: false }];
  };
  const readAll = async (type: keyof typeof SPACE_COLLECTIONS): Promise<HeldSpace[]> => {
    const { spaces, whole } = await find(did, type).catch(() => ({ spaces: [], whole: false }));
    if (whole && spaces.length === 0) return [{ space: type, available: true, records: [] }];
    const held: HeldSpace[] = [];
    for (const address of spaces) held.push(...(await read(type, address)));
    return whole ? held : [...held, { space: type, available: false }];
  };
  return (await untilStopped(stop, ms, () => Promise.all(types.map(readAll)))).flat();
}

/**
 * What plugins stored in the member's data server, a space for each. One more entry says so when not all can be read: of
 * that space when something of it is missing, else of them all.
 */
export async function pluginSpacesOf(
  kept: (did: Did) => Promise<{
    readonly kept: readonly {
      readonly key: string;
      readonly values: Readonly<Record<string, unknown>>;
      readonly whole?: false;
    }[];
    readonly more: boolean;
  }>,
  did: Did,
): Promise<HeldSpace[]> {
  const type = "sh.unset.space.plugin";
  // The export says it is missing, as for any space the data server does not answer for.
  const found = await kept(did).catch(() => null);
  if (found === null) return [{ space: type, available: false }];
  const spaces = found.kept.flatMap(({ key, values, whole }): HeldSpace[] => {
    const space = `${type}/${key}`;
    const records = Object.entries(values).map(([rkey, value]) => ({
      collection: "sh.unset.plugin.value",
      rkey,
      value,
    }));
    const held = { space, available: true, records } as const;
    if (whole !== false) return [held];
    return [...(records.length === 0 ? [] : [held]), { space, available: false }];
  });
  // Beside those that are here, the export says that some are missing.
  return found.more ? [...spaces, { space: type, available: false }] : spaces;
}

/** A signed-in browser as the sessions list gives it (modules/session SessionSummary). */
type ListedSession = {
  readonly id: string;
  readonly label: string;
  readonly current: boolean;
  readonly createdAt: Date;
  readonly lastActiveAt: Date;
  readonly address: string | null;
};

export type ExportPorts = {
  /** The caller's signed-in browsers; refuses a session older than a day, as Security's list does. */
  readonly sessions: (
    headers: Headers,
  ) => Promise<
    { ok: true; sessions: readonly ListedSession[] } | { ok: false; reason: "no_session" | "sign_in_again" }
  >;
  readonly userOf: (did: Did) => Promise<string | null>;
  readonly auth: (userId: string) => Promise<AuthHeld | null>;
  /** `viewer`: the browser that asks, which is told no more notifications than its inbox tells it. */
  readonly app: (viewer: NotificationViewer, did: Did) => Promise<AppHeld>;
  readonly plugins: (did: Did) => Promise<readonly HeldPlugin[]>;
  readonly spaces: (did: Did) => Promise<readonly HeldSpace[]>;
  /** Null without a chat account, or chat not configured; undefined when the chat server did not answer. */
  readonly chatServer: (did: Did) => Promise<ChatServerHeld | null | undefined>;
};

/**
 * The member's export, or why there is none. Throws when one of our own stores cannot answer. The member's data server and
 * the chat server may fail it: `coverage` names what is missing then.
 */
export async function exportMember(
  ports: ExportPorts,
  did: Did,
  headers: Headers,
  signedIn: readonly ListedSession[],
): Promise<MemberExport | "no_session" | "sign_in_again"> {
  const userId = await ports.userOf(did);
  const browser = signedIn.find(({ current }) => current);
  if (userId === null || browser === undefined) return "no_session";
  const [auth, app, plugins, spaces, chatServer] = await Promise.all([
    ports.auth(userId),
    ports.app({ userId, sessionId: browser.id, sessionCreatedAt: browser.createdAt }, did),
    ports.plugins(did),
    ports.spaces(did),
    // An export without the chat server's part still goes out; wiring/auth.ts logs the failure.
    // ast-grep-ignore: no-silent-catch
    ports.chatServer(did).catch(() => undefined),
  ]);
  if (auth === null) return "no_session";
  // Gathering takes a while, and the start of a deletion ends the session, so both are asked again last. The answer
  // is one body, not a stream: a deletion comes before all of it or after all of it.
  if ((await ports.userOf(did)) !== userId) return "no_session";
  const still = await ports.sessions(headers);
  if (!still.ok) return still.reason;
  const { passkeys, agentConsents, ...account } = auth;
  const unread = spaces.flatMap(({ space, available }) =>
    // A type without a key: its spaces could not all be found.
    available
      ? []
      : [{ section: "spaces" as const, space, missing: MISSING[space.includes("/") ? "records" : "spaces"] }],
  );
  const chatUnread = { section: "chatServer", space: null, missing: MISSING.chatServer } as const;
  return {
    account: { did, ...account },
    signIns: signedIn.map((s) => ({
      browser: s.label,
      thisBrowser: s.current,
      signedInAt: s.createdAt,
      lastActiveAt: s.lastActiveAt,
      address: s.address,
    })),
    passkeys,
    agentConsents,
    plugins,
    spaces,
    chatServer:
      chatServer === null ? null : chatServer === undefined ? { available: false } : { available: true, ...chatServer },
    coverage: { incomplete: chatServer === undefined ? [...unread, chatUnread] : unread, outside: OUTSIDE },
    sections: HELD,
    ...app,
  };
}
