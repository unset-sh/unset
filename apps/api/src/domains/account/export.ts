// A copy of everything unset.sh keeps about a member, for them to download. Secrets stay out (session tokens, the
// authenticator secret and backup codes, sealed grants and keys), and so do sealed picture-safety evidence and records
// on the member's own PDS, which its own copy holds.
import type { HeldPlugin } from "../plugins/index.ts";
import type { Did } from "../identity/index.ts";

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
  readonly communities: readonly { readonly group: Did; readonly since: Date }[];
};

export type MemberExport = {
  readonly account: { readonly did: Did } & Omit<AuthHeld, "passkeys">;
  readonly signIns: readonly ExportedSignIn[];
  readonly passkeys: AuthHeld["passkeys"];
  readonly plugins: readonly HeldPlugin[];
} & AppHeld;

/** A signed-in browser as the sessions list gives it (modules/session SessionSummary). */
type ListedSession = {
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
  readonly app: (userId: string, did: Did) => Promise<AppHeld>;
  readonly plugins: (did: Did) => Promise<readonly HeldPlugin[]>;
};

/** The member's export, or why there is none. Throws when a store cannot answer, so no partial copy is handed out. */
export async function exportMember(
  ports: ExportPorts,
  did: Did,
  headers: Headers,
): Promise<MemberExport | "no_session" | "sign_in_again"> {
  const listed = await ports.sessions(headers);
  if (!listed.ok) return listed.reason;
  const userId = await ports.userOf(did);
  if (userId === null) return "no_session";
  const [auth, app, plugins] = await Promise.all([ports.auth(userId), ports.app(userId, did), ports.plugins(did)]);
  if (auth === null) return "no_session";
  const { passkeys, ...account } = auth;
  return {
    account: { did, ...account },
    signIns: listed.sessions.map((s) => ({
      browser: s.label,
      thisBrowser: s.current,
      signedInAt: s.createdAt,
      lastActiveAt: s.lastActiveAt,
      address: s.address,
    })),
    passkeys,
    plugins,
    ...app,
  };
}
