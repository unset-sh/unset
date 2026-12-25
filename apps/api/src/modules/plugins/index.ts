// A member's plugins: what Core offers, installing one with the grants they choose, removing it, its UI page and
// running it. Each route acts on the caller's own installations; installing more access also needs a fresh confirmation.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../shared/authz/index.ts";
import { consentOf, isOperation } from "@unset-sh/plugin-contract";
import type { Plugins, PluginsWhenOff } from "./broker.ts";
import type { SpaceValues } from "./space-values.ts";
import { authz, isActiveMember } from "../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import type { PasskeysPort } from "../security/passkey/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import {
  DataUnavailable,
  InstallationChanged,
  InstallBody,
  InstallConflict,
  InstallRefused,
  InvokeBody,
  NotRequested,
  Outcome,
  PluginList,
  PluginParams,
  Refused,
  SaveSettingsBody,
  SettingsBody,
  SettingsRefused,
  StoredList,
  StoredParams,
  StoredQuery,
  UiBody,
} from "./model.ts";

export type PluginDeps = {
  readonly sessions: Pick<SessionsPort, "current" | "viewer">;
  readonly authorizer: Authorizer;
  readonly passkeys: Pick<PasskeysPort, "gate">;
  /** Undefined where no plugin runner is configured: nothing is offered, and running anything answers 404. */
  readonly plugins?: Plugins | undefined;
  /** What stands in then for the caller's own installations. */
  readonly pluginsWhenOff: PluginsWhenOff;
  /** What plugins stored in members' own data servers, whether or not plugins run. Undefined while nothing can be there. */
  readonly spaceValues?: Pick<SpaceValues, "listed" | "delete"> | undefined;
  /** Whether plugins store there now, so that a removal leaves the values. */
  readonly valuesStay?: boolean;
};

const manage = { resource: "account", action: "manage_security", whileInactive: "own account" } as const;

export function plugin({
  sessions,
  authorizer,
  passkeys,
  plugins,
  pluginsWhenOff,
  spaceValues,
  valuesStay = false,
}: PluginDeps) {
  return new Elysia({ name: "plugins" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/plugins",
      {
        authz: manage,
        response: {
          200: PluginList,
          401: Refused[401],
          403: Refused[403],
          503: Refused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The plugins Core offers and the caller's installations",
          description:
            "Each plugin with its author and the operations it asks for, and what the caller installed and granted. " +
            "An installation whose author changed since the caller consented, or whose consent lapsed (`askAgain`), runs nothing until they install it again. " +
            "One that is not `enabled` is off because its removal did not finish. `withdrawn` names the caller's installations of plugins Core does not offer now: all of them while plugins are switched off.",
          tags: ["plugins"],
        },
      },
      async ({ session }) => {
        const { offered, withdrawn } = await (plugins ?? pluginsWhenOff).list(session.did);
        const data = offered.map(
          ({ manifest, ui, installation, opened, authorChanged, switchedOff, authorHandle }) => ({
            name: manifest.name,
            version: manifest.version,
            title: manifest.title,
            description: manifest.description,
            author: manifest.author,
            ...(authorHandle === null ? {} : { authorHandle }),
            operations: manifest.operations.map((id) => ({
              id,
              consent: consentOf(id),
            })),
            ui,
            switchedOff,
            ...(installation === null || opened === null
              ? {}
              : {
                  installation: {
                    enabled: installation.enabled,
                    operations: [...installation.operations],
                    authorChanged,
                    askAgain: installation.askAgain === true,
                    opened,
                  },
                }),
          }),
        );
        return { data, valuesStay, withdrawn: [...withdrawn] };
      },
    )
    .put(
      "/me/plugins/:name",
      {
        authz: manage,
        params: PluginParams,
        parse: "json",
        body: InstallBody,
        response: {
          204: t.Undefined(),
          401: Refused[401],
          403: InstallRefused,
          404: Refused[404],
          503: Refused[503],
          ...ALWAYS,
          400: NotRequested,
          409: InstallConflict,
        },
        detail: {
          summary: "Install a plugin, or change its grants",
          description:
            "Enables the plugin with exactly the operations given, each one it asks for (`not_requested` otherwise), " +
            "by the author the member was shown (`author_changed` once the plugin offered is by another). An " +
            "operation left out is revoked. A plugin switched off for everyone is given nothing (`switched_off`). Installing, enabling, granting an " +
            "operation it did not hold, or consenting to an author not yet recorded needs a confirmation from the last " +
            "five minutes, as deleting the account does (`passkey_required`, or `sign_in_again` for a member with no " +
            "way to confirm); revoking alone does not. While the caller's account is inactive only revoking is allowed, and anything " +
            "more is `forbidden`. When this author's plugin stored something in the caller's data server " +
            "before, adding it is `values_kept` until `kept` says whether it gets that or it is deleted first. " +
            "One whose removal did not finish is `removal_unfinished` unless `again` is true: what unset kept for it is then " +
            "deleted first, and it starts anew.",
          tags: ["plugins"],
        },
      },
      async ({ request, params, body, status }) => {
        if (plugins === undefined) return status(404, problem(404, "not_found"));
        const who = await sessions.viewer(request.headers);
        if (who === null) return status(401, problem(401, "no_session"));
        if (!body.operations.every(isOperation)) return status(400, problem(400, "not_requested"));
        const { operations, author, kept, again } = body;
        const install = (confirmed: boolean) =>
          plugins.install(who, params.name, operations, author, confirmed, { kept, again });
        let result = await install(false);
        if (!result.ok && result.reason === "unconfirmed") {
          // It would give the plugin more, which someone whose account is inactive may only take back.
          const active = await isActiveMember(authorizer, who);
          if (active === "unavailable") return status(503, problem(503, "authorization_unavailable"));
          if (active === "deny") return status(403, problem(403, "forbidden"));
          const gate = await passkeys.gate(request.headers);
          if (gate === "no_session") return status(401, problem(401, "no_session"));
          if (gate !== null) return status(403, problem(403, gate));
          result = await install(true);
        }
        if (result.ok) return status(204, undefined);
        if (result.reason === "unknown") return status(404, problem(404, "not_found"));
        if (
          result.reason === "author_changed" ||
          result.reason === "removal_unfinished" ||
          result.reason === "switched_off" ||
          result.reason === "values_kept"
        )
          return status(409, problem(409, result.reason));
        if (result.reason === "not_requested") return status(400, problem(400, "not_requested"));
        return status(503, problem(503, "authorization_unavailable"));
      },
    )
    .delete(
      "/me/plugins/:name",
      {
        authz: manage,
        params: PluginParams,
        response: {
          204: t.Undefined(),
          401: Refused[401],
          403: Refused[403],
          404: Refused[404],
          503: DataUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "Remove a plugin",
          description:
            "Switches the plugin off, which revokes every grant it held, deletes what it stored for the caller, then the " +
            "installation. On a 503 the plugin stays installed, switched off; removing again finishes. " +
            "One not installed is `not_found`.",
          tags: ["plugins"],
        },
      },
      async ({ request, params, status }) => {
        const who = await sessions.viewer(request.headers);
        if (who === null) return status(401, problem(401, "no_session"));
        const removed =
          plugins !== undefined
            ? await plugins.remove(who, params.name)
            : (await pluginsWhenOff.switchOff(who, params.name))
              ? "data_unavailable"
              : "not_installed";
        if (removed === "removed") return status(204, undefined);
        if (removed === "not_installed") return status(404, problem(404, "not_found"));
        return status(503, problem(503, "plugin_data_unavailable"));
      },
    )
    .get(
      "/me/plugins/:name/ui",
      {
        caller: true,
        params: PluginParams,
        response: {
          200: UiBody,
          401: Refused[401],
          403: Refused[403],
          404: Refused[404],
          503: Refused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "An installed plugin's UI page",
          description:
            "The page from the plugin's own package, and its SHA-256, for the caller who has it enabled. Web shows it in a sandboxed " +
            "frame with no origin, no network and no access to web's page.",
          tags: ["plugins"],
        },
      },
      async ({ session, params, status }) => {
        const page = plugins === undefined ? null : await plugins.ui(session.did, params.name);
        return page === null ? status(404, problem(404, "not_found")) : { html: page.html, hash: page.hash };
      },
    )
    .get(
      "/me/plugins/:name/settings",
      {
        caller: true,
        params: PluginParams,
        response: {
          200: SettingsBody,
          401: Refused[401],
          403: Refused[403],
          404: Refused[404],
          503: DataUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "An installed plugin's options and the caller's values",
          description:
            "The settings the plugin's manifest declares, for Core to draw as a form, with the value the caller set " +
            "for each (its default when never set). An empty list for a plugin with none.",
          tags: ["plugins"],
        },
      },
      async ({ session, params, status }) => {
        const found = plugins === undefined ? null : await plugins.settings(session.did, params.name);
        if (found === null) return status(404, problem(404, "not_found"));
        if (found === "unavailable") return status(503, problem(503, "plugin_data_unavailable"));
        return {
          settings: found.settings.map((setting) =>
            setting.kind === "choice" ? { ...setting, choices: [...setting.choices] } : { ...setting },
          ),
          values: { ...found.values },
          version: found.version,
        };
      },
    )
    .put(
      "/me/plugins/:name/settings",
      {
        authz: { resource: "profile", action: "update" },
        params: PluginParams,
        parse: "json",
        body: SaveSettingsBody,
        response: {
          204: t.Undefined(),
          401: Refused[401],
          403: Refused[403],
          404: Refused[404],
          503: DataUnavailable,
          ...ALWAYS,
          400: SettingsRefused,
          409: InstallationChanged,
        },
        detail: {
          summary: "Set the caller's options for an installed plugin",
          description:
            "Saves a value for each setting, each one the setting takes (`setting_invalid` otherwise); a setting left " +
            "out goes back to its default. `version` is the one the options were read with; once the installation is " +
            "another it is `installation_changed`, and nothing is saved. The plugin reads them with sh.unset.plugin.settings.read once granted.",
          tags: ["plugins"],
        },
      },
      async ({ session, params, body, status }) => {
        if (plugins === undefined) return status(404, problem(404, "not_found"));
        const saved = await plugins.saveSettings(session.did, params.name, body.version, body.values);
        if (saved === "saved") return status(204, undefined);
        if (saved === "not_found") return status(404, problem(404, "not_found"));
        if (saved === "changed") return status(409, problem(409, "installation_changed"));
        if (saved === "unavailable") return status(503, problem(503, "plugin_data_unavailable"));
        return status(400, problem(400, saved === "too_large" ? "settings_too_large" : "setting_invalid"));
      },
    )
    .post(
      "/me/plugins/:name/invoke",
      {
        caller: true,
        params: PluginParams,
        parse: "json",
        body: InvokeBody,
        response: {
          200: Outcome,
          401: Refused[401],
          403: Refused[403],
          404: Refused[404],
          503: Refused[503],
          ...ALWAYS,
          409: InstallationChanged,
        },
        detail: {
          summary: "Run an installed plugin's backend once",
          description:
            "Runs the plugin's backend in its own isolate for the caller. Each Core operation it calls is " +
            "refused unless the caller granted it and may do it themselves. The outcome is the plugin's answer, " +
            "or why it did not finish. `opened` is the one the list gave with the UI page that asks: once the " +
            "installation or the approved package is another it is `installation_changed`, and nothing runs.",
          tags: ["plugins"],
        },
      },
      async ({ session, params, body, status }) => {
        const outcome =
          plugins === undefined ? null : await plugins.invoke(session.did, params.name, body.input, body.opened);
        if (outcome === "changed") return status(409, problem(409, "installation_changed"));
        return outcome === null ? status(404, problem(404, "not_found")) : outcome;
      },
    )
    .get(
      "/me/plugin-data",
      {
        authz: manage,
        query: StoredQuery,
        response: {
          200: StoredList,
          401: Refused[401],
          403: Refused[403],
          503: DataUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "What plugins stored in the caller's own data server",
          description:
            "One entry for each plugin and author with something there, installed or not, offered or not. Deletions the " +
            "caller began that have not finished (`deleting`) come first, also with nothing left there, then the spaces " +
            "that can be a plugin's. `more` is true when there are more than are read at once: `next` is then the `after` " +
            "to ask for the rest with, and one answer may list nothing. An unreadable one makes the whole answer " +
            "`plugin_data_unavailable`. The values themselves are in the caller's data export.",
          tags: ["plugins"],
        },
      },
      async ({ session, query, status }) => {
        if (spaceValues === undefined) return { data: [], more: false };
        // Answered as unavailable, never as an empty list.
        const found = await spaceValues.listed(session.did, query.after).catch(() => null);
        if (found === null) return status(503, problem(503, "plugin_data_unavailable"));
        return {
          data: found.listed.map(({ key, plugin, deleting }) => ({ key, ...plugin, deleting })),
          more: found.next !== undefined,
          ...(found.next === undefined ? {} : { next: found.next }),
        };
      },
    )
    .delete(
      "/me/plugin-data/:key",
      {
        authz: manage,
        params: StoredParams,
        response: {
          204: t.Undefined(),
          401: Refused[401],
          403: InstallRefused,
          404: Refused[404],
          503: DataUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "Delete what a plugin stored in the caller's own data server",
          description:
            "Works for a plugin that is removed or no longer offered, and while plugins are switched off. It needs a " +
            "confirmation from the last five minutes. On a 503 it is not known to be complete, nor that it began: once it " +
            "has, `/me/plugin-data` lists it as `deleting`, and the plugin stores nothing until deleting it again has " +
            "finished. Removing the plugin deletes none of this.",
          tags: ["plugins"],
        },
      },
      async ({ request, params, status }) => {
        const gate = await passkeys.gate(request.headers);
        if (gate === "no_session") return status(401, problem(401, "no_session"));
        if (gate !== null) return status(403, problem(403, gate));
        if (spaceValues === undefined) return status(404, problem(404, "not_found"));
        const who = await sessions.viewer(request.headers);
        if (who === null) return status(401, problem(401, "no_session"));
        // Answered as unavailable; a deletion that began stays on record.
        const deleted = await spaceValues.delete(who, params.key).catch(() => null);
        if (deleted === null) return status(503, problem(503, "plugin_data_unavailable"));
        return deleted === "deleted" ? status(204, undefined) : status(404, problem(404, "not_found"));
      },
    );
}
