// The notification settings routes' request and response schemas (packages/lexicons/lexicons/sh/unset/notification/settings.json).
import { t } from "elysia";
import { Problem } from "../../../shared/http/problem.ts";
import { closed } from "../../../shared/http/schema.ts";

const SOURCE = "^(security|people|communities|community:did:plc:[a-z2-7]{24}|plugin:[a-z][a-z0-9-]{1,39})$";

export const SourceBody = closed({
  source: t.String({ pattern: SOURCE }),
  /** Security: always shown and counted. */
  locked: t.Boolean(),
  show: t.Boolean(),
  badge: t.Boolean(),
  /** The caller's own choice for this sender, kept until it is reset; absent when it follows the default. */
  chosen: t.Optional(t.Literal(true)),
  /** Hidden already; the caller's server has not saved it yet. */
  saving: t.Optional(t.Literal(true)),
  plugin: t.Optional(
    closed({ name: t.String({ pattern: "^[a-z][a-z0-9-]{1,39}$" }), title: t.String({ minLength: 1, maxLength: 40 }) }),
  ),
  community: t.Optional(
    closed({
      did: t.String({ pattern: "^did:plc:[a-z2-7]{24}$" }),
      handle: t.String({ minLength: 1, maxLength: 253 }),
      displayName: t.Optional(t.String({ maxLength: 640 })),
    }),
  ),
});

export const SettingsBody = closed({
  data: t.Array(SourceBody),
  /** The caller's server did not answer: these are the choices as last read. */
  old: t.Optional(t.Literal(true)),
});

export const SettingsEditBody = closed({
  changes: t.Array(
    closed({
      source: t.String({ pattern: SOURCE }),
      show: t.Optional(t.Boolean()),
      badge: t.Optional(t.Boolean()),
      /** Takes the caller's own choice away, so the sender follows the default again. Needs `was`. */
      reset: t.Optional(t.Literal(true)),
      /** The choice the caller was shown. */
      was: t.Optional(closed({ show: t.Boolean(), badge: t.Boolean() })),
    }),
    { minItems: 1, maxItems: 100 },
  ),
});

export const SettingsRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
export const SettingsFailed = Problem(502, ["failed"]);
export const SettingsInvalid = Problem(422, ["invalid_request", "settings_full"]);
export const SettingsConflict = Problem(409, ["conflict"]);
