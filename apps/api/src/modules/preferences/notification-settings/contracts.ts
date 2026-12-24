// What the notification settings routes call: the notifications section of the caller's sh.unset.preferences record in their
// private space (modules/preferences/notification-settings/settings.ts), and the senders that may notify them. No Elysia here.
import type { Did } from "../../../shared/identity/index.ts";

/** A sender: the account's own security, people (follows and friendships), or one plugin by its manifest name. */
export type Source = "security" | "people" | "communities" | `community:${Did}` | `plugin:${string}`;

export type Choice = { readonly show: boolean; readonly badge: boolean };

/** The member's choices, only for senders they changed. */
export type Settings = ReadonlyMap<Source, Choice>;

/**
 * One change a save asks for: the fields given are set, the others kept; `reset` takes the sender's own choice away.
 * `was` is the choice a member who resets was shown: one made since then stays, and the reset is a conflict. A field
 * needs none, since a box holds either what was shown or already what is asked.
 */
export type Change = {
  readonly source: string;
  readonly show?: boolean;
  readonly badge?: boolean;
  readonly reset?: true;
  readonly was?: Choice;
};

/** The member whose choices these are: their server is asked by DID, what is held here is kept by user id. */
export type Member = { readonly did: Did; readonly userId: string };

/** A sender hidden here, and the request that hid it. */
export type Hold = { readonly source: Source; readonly by: string };

/** The choices as last read, and what was hidden here since. */
export type HeldChoices = {
  /** Null until the record was read once. */
  readonly settings: Settings | null;
  /** They were read, and nothing said since that they may have changed. Until then the inbox lists nothing by them. */
  readonly known: boolean;
  /** Hidden here; the record does not say so yet. */
  readonly muted: readonly Source[];
  readonly holds: readonly Hold[];
  /** How often a sender was hidden here. More than before means that someone hid one since. */
  readonly hides: number;
  /** The record should be read again, and the member's server may be asked. */
  readonly due: boolean;
  readonly version: number;
};

/** What is held of each member's choices. Nothing is kept for a user who is gone or going. */
export type ChoicesStore = {
  readonly of: (userId: string) => Promise<HeldChoices>;
  /**
   * Hides `sources` from now on for the request `by`, until a save that found it here is `saved`, or `by` takes them
   * back. A sender stays hidden while any request holds it. Answers `hides` with this one counted. Throws for a user who
   * is gone.
   */
  readonly mute: (userId: string, sources: readonly Source[], by: string) => Promise<number>;
  /** Takes back what `by` hid: its save was refused. */
  readonly unmute: (userId: string, by: string) => Promise<void>;
  /**
   * What `by` hid waits for the member's server. It stays as it is, held by a request that is over and so takes nothing
   * back; earlier requests need not hold the same senders any longer.
   */
  readonly wait: (userId: string, by: string) => Promise<void>;
  /**
   * What a save wrote, which ends the holds it found here and settled: what came since is not in it, and stays. The
   * choices are not known by it when `version` is no longer the one held as it began: another app may have changed them.
   */
  readonly saved: (userId: string, settings: Settings, settled: readonly Hold[], version: number) => Promise<void>;
  /** What a read found, kept only while `version` is still the one held as it began. */
  readonly read: (userId: string, settings: Settings, version: number) => Promise<void>;
  readonly failed: (userId: string) => Promise<void>;
  /** The record may have changed: what is held is not known to be right until it is read again. */
  readonly changed: (userId: string) => Promise<void>;
};

type Failure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";

/** One sender as the page lists it; a plugin carries its manifest name and title. */
export type SourceView = Choice & {
  readonly source: Source;
  readonly locked: boolean;
  /** The member's own choice for this sender, kept until it is reset; absent when it follows the default. */
  readonly chosen?: true;
  /** Hidden here already; their server has not saved it yet. */
  readonly saving?: true;
  readonly plugin?: { readonly name: string; readonly title: string };
  readonly community?: { readonly did: Did; readonly handle: string; readonly displayName?: string };
};

/** `old`: their server did not answer, so these are the choices as last read. */
export type SourcesRead = { readonly ok: true; readonly sources: SourceView[]; readonly old?: true };

export type NotificationSettingsPort = {
  list(member: Member): Promise<SourcesRead | { ok: false; reason: Failure }>;
  edit(
    member: Member,
    changes: readonly Change[],
  ): Promise<SourcesRead | { ok: false; reason: Failure | "invalid_request" | "full" | "conflict" }>;
};
