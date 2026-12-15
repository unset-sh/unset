// What the notification settings routes call: the caller's sh.unset.notification.settings record in their private
// space (domains/notifications/settings.ts), and the senders that may notify them. No Elysia here.
import type { Did } from "../../domains/identity/index.ts";
import type { Change, Choice, Source } from "../../domains/notifications/settings.ts";

type Failure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";

/** One sender as the page lists it; a plugin carries its manifest name and title. */
export type SourceView = Choice & {
  readonly source: Source;
  readonly locked: boolean;
  readonly plugin?: { readonly name: string; readonly title: string };
  readonly community?: { readonly did: Did; readonly handle: string; readonly displayName?: string };
};

export type NotificationSettingsPort = {
  list(did: Did): Promise<{ ok: true; sources: SourceView[] } | { ok: false; reason: Failure }>;
  edit(
    did: Did,
    changes: readonly Change[],
  ): Promise<{ ok: true; sources: SourceView[] } | { ok: false; reason: Failure | "invalid_request" | "conflict" }>;
};
