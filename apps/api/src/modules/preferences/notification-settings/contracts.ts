// What the notification settings routes call: the caller's sh.unset.notification.settings record in their private
// space (modules/preferences/notification-settings/settings.ts), and the senders that may notify them. No Elysia here.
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

/** The choices as last read, and what was hidden here since. */
export type HeldChoices = {
  /** Null until the record was read once. */
  readonly settings: Settings | null;
  /** Hidden here; the record does not say so yet. */
  readonly muted: readonly Source[];
  /** The record should be read again, and the member's server may be asked. */
  readonly due: boolean;
  readonly version: number;
};

/** Whose a hidden sender is once its save waits for the member's server: no request's, so none takes it back. */
export const WAITING = "00000000-0000-0000-0000-000000000000";

/** What is held of each member's choices. Nothing is kept for a user who is gone or going. */
export type ChoicesStore = {
  readonly of: (userId: string) => Promise<HeldChoices>;
  /**
   * Hides `sources` from now on for `by`, a request's own id or `WAITING`, until `saved` names them or `by` takes them
   * back. A sender stays hidden while anyone holds it. Throws for a user who is gone.
   */
  readonly mute: (userId: string, sources: readonly Source[], by: string) => Promise<void>;
  /** Takes back what `by` hid, and nothing that another holds. */
  readonly unmute: (userId: string, by: string) => Promise<void>;
  /** What a save wrote, with the hidden senders it `settled`. */
  readonly saved: (userId: string, settings: Settings, settled: readonly Source[]) => Promise<void>;
  /** What a read found, kept only while `version` is still the one held as it began. */
  readonly read: (userId: string, settings: Settings, version: number) => Promise<void>;
  readonly failed: (userId: string) => Promise<void>;
  /** The record changed elsewhere: what is held stands until it is read again. */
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
  ): Promise<SourcesRead | { ok: false; reason: Failure | "invalid_request" | "conflict" }>;
};
