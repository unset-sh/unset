// The plugin routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

export const PluginParams = closed({ name: t.String({ pattern: "^[a-z][a-z0-9-]{1,39}$" }) });
const Operation = t.String({ minLength: 1, maxLength: 317 });

export const PluginList = closed({
  data: t.Array(
    closed({
      name: t.String(),
      version: t.String(),
      title: t.String(),
      description: t.String(),
      /** The DID of its author. */
      author: t.String(),
      /** The operations it asks for, each with what it lets the plugin do; the member grants any of them. */
      operations: t.Array(closed({ id: Operation, consent: t.String() })),
      /** The SHA-256 of its UI page, which names the page for as long as it is the one installed. */
      ui: t.String({ pattern: "^[0-9a-f]{64}$" }),
      /** Absent: not installed. */
      installation: t.Optional(closed({ enabled: t.Boolean(), operations: t.Array(Operation) })),
    }),
    { maxItems: 100 },
  ),
});

export const InstallBody = closed({ operations: t.Array(Operation, { maxItems: 16 }) });
/** The plugin's own UI page and its SHA-256, served by web in a sandboxed frame with no origin and no network. */
export const UiBody = closed({ html: t.String({ maxLength: 1 << 20 }), hash: t.String({ pattern: "^[0-9a-f]{64}$" }) });
export const InvokeBody = closed({ input: t.Unknown() });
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
/** Removing a plugin whose stored values could not be deleted yet; removing it again retries. */
export const RemoveUnavailable = Problem(503, ["authorization_unavailable", "plugin_data_unavailable"]);
export const NotRequested = Problem(400, ["invalid_request", "not_requested"]);
