// The plugin routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../shared/http/problem.ts";
import { closed } from "../../shared/http/schema.ts";

export const PluginParams = closed({ name: t.String({ pattern: "^[a-z][a-z0-9-]{1,39}$" }) });
const Operation = t.String({ minLength: 1, maxLength: 317 });

/** One installation of a plugin and the approved package it had, as the list named them. */
const Opened = t.String({ minLength: 1, maxLength: 200 });
export const PluginList = closed({
  data: t.Array(
    closed({
      name: t.String(),
      version: t.String(),
      title: t.String(),
      description: t.String(),
      /** The DID of its author. */
      author: t.String(),
      /** The author's handle when it verifies both ways; absent otherwise. */
      authorHandle: t.Optional(t.String()),
      /** The operations it asks for, each with what it lets the plugin do; the member grants any of them. */
      operations: t.Array(closed({ id: Operation, consent: t.String() })),
      /** The SHA-256 of its UI page, which names the page for as long as it is the one installed. */
      ui: t.String({ pattern: "^[0-9a-f]{64}$" }),
      /** Switched off for everyone: it does nothing and cannot be added; one that is installed can be removed. */
      switchedOff: t.Boolean(),
      /**
       * Absent: not installed. `authorChanged`: the member consented to another author, so it is off until they install
       * it again. `askAgain`: their consent lapsed, as when the plugin was gone for a while; off until then too. Not
       * `enabled` under the same author: its removal did not finish. `opened` names this installation and the package
       * whose `ui` this is: a page showing it runs the plugin with that name.
       */
      installation: t.Optional(
        closed({
          enabled: t.Boolean(),
          operations: t.Array(Operation),
          authorChanged: t.Boolean(),
          askAgain: t.Boolean(),
          opened: Opened,
        }),
      ),
    }),
    { maxItems: 100 },
  ),
  /** Whether what a plugin stores is the caller's to keep when it is removed (`/me/plugin-data`); deleted with it otherwise. */
  valuesStay: t.Boolean(),
  /**
   * What the caller installed that Core offers no longer: it runs nothing, and can be removed. Not `enabled`: a removal
   * did not finish.
   */
  withdrawn: t.Array(closed({ name: t.String(), author: t.Optional(t.String()), enabled: t.Boolean() })),
});

const Described = { label: t.String(), description: t.Optional(t.String()) };
/** A plugin's option as Core draws it (manifest `settings`). */
const Setting = t.Union([
  closed({ key: t.String(), ...Described, kind: t.Literal("toggle") }),
  closed({ key: t.String(), ...Described, kind: t.Literal("text"), maxLength: t.Integer({ minimum: 1 }) }),
  closed({ key: t.String(), ...Described, kind: t.Literal("choice"), choices: t.Array(t.String()) }),
]);
const SettingValues = t.Record(t.String({ pattern: "^[a-z][a-zA-Z0-9]{0,39}$" }), t.Union([t.Boolean(), t.String()]), {
  maxProperties: 16,
});
/** Names one installation as it is: a removal, a new install and any change of what it may do give it another. */
const InstallationVersion = t.String({ minLength: 1, maxLength: 64 });
export const SettingsBody = closed({
  settings: t.Array(Setting, { maxItems: 16 }),
  values: SettingValues,
  version: InstallationVersion,
});
/** `version`: the one SettingsBody gave with the options the member was shown. */
export const SaveSettingsBody = closed({ version: InstallationVersion, values: SettingValues });
export const InstallationChanged = Problem(409, ["installation_changed"]);
export const SettingsRefused = Problem(400, ["invalid_request", "setting_invalid", "settings_too_large"]);

/**
 * `author`: the author's DID the member was shown; another author is `author_changed`. `kept`: what to do with what this
 * plugin stored in the member's data server before, once asked (`values_kept`). `again`: the member chose to add a plugin
 * whose removal did not finish; without it that is `removal_unfinished`.
 */
export const InstallBody = closed({
  operations: t.Array(Operation, { maxItems: 16 }),
  author: t.String({ maxLength: 2048 }),
  kept: t.Optional(t.UnionEnum(["use", "delete"])),
  again: t.Optional(t.Boolean()),
});
export const InstallConflict = Problem(409, ["author_changed", "removal_unfinished", "switched_off", "values_kept"]);
/** The plugin's own UI page and its SHA-256, served by web in a sandboxed frame with no origin and no network. */
export const UiBody = closed({ html: t.String({ maxLength: 1 << 20 }), hash: t.String({ pattern: "^[0-9a-f]{64}$" }) });
/** `opened`: the one PluginList gave with the `ui` the member has before them. */
export const InvokeBody = closed({ input: t.Unknown(), opened: Opened });
export const Outcome = t.Union([
  closed({ ok: t.Literal(true), value: t.Unknown() }),
  closed({
    ok: t.Literal(false),
    error: t.UnionEnum(["failed", "timeout", "cancelled", "crashed", "protocol", "unavailable"]),
  }),
]);

export const Refused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  404: Problem(404, ["not_found"]),
  503: Problem(503, ["authorization_unavailable"]),
} as const;
/** Installing or widening a plugin's grants without a fresh confirmation (`PasskeysPort.gate`). */
export const InstallRefused = Problem(403, ["untrusted_origin", "forbidden", "sign_in_again", "passkey_required"]);
/** The member's data server, which holds what plugins stored, did not do its part; each route says what stands then. */
export const DataUnavailable = Problem(503, ["authorization_unavailable", "plugin_data_unavailable"]);
export const NotRequested = Problem(400, ["invalid_request", "not_requested"]);

/** What plugins stored in the caller's own data server, by the space it is in; `name` and `author` when the key names one. */
export const StoredList = closed({
  data: t.Array(
    closed({
      key: t.String(),
      name: t.Optional(t.String()),
      author: t.Optional(t.String()),
      /** A deletion of it began and has not finished: deleting it again finishes. */
      deleting: t.Boolean(),
    }),
  ),
  /** There is more than is listed: the rest is asked for `after` this `next`. */
  more: t.Boolean(),
  next: t.Optional(t.String()),
});
export const StoredParams = closed({ key: t.String({ minLength: 1, maxLength: 512 }) });
/** A space's key is a record key (com.atproto.space.createSpace). This one only says where in the caller's own to go on. */
export const StoredQuery = t.Object({ after: t.Optional(t.String({ pattern: "^[A-Za-z0-9._:~-]{1,512}$" })) });
