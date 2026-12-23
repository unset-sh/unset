// The member's plugins over the internal API (apps/api modules/plugins).
import type { ErrorCode } from "../../errors/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, type CodesOf } from "./responses.ts";

type Route = Api["me"]["plugins"];
type Codes = CodesOf<
  | Route["get"]
  | Route[":name"]["put"]
  | Route[":name"]["delete"]
  | Route[":name"]["ui"]["get"]
  | Route[":name"]["invoke"]["post"]
  | Route[":name"]["settings"]["get"]
  | Route[":name"]["settings"]["put"]
>;

const PLUGINS = {
  no_session: "login.session_ended",
  forbidden: "plugins.forbidden",
  authorization_unavailable: "plugins.unavailable",
  plugin_data_unavailable: "plugins.not_removed",
  not_found: "plugins.not_found",
  not_requested: "plugins.not_requested",
  author_changed: "plugins.author_changed",
  switched_off: "plugins.switched_off",
  removal_unfinished: "plugins.removal_unfinished",
  invalid_request: "plugins.not_found",
  failed: "plugins.unavailable",
  passkey_required: "security.passkey_required",
  sign_in_again: "plugins.sign_in_again",
  setting_invalid: "plugins.setting_invalid",
  settings_too_large: "plugins.settings_full",
  installation_changed: "plugins.settings_changed",
} as const satisfies Record<Codes, ErrorCode>;

/** Reading or saving options: the store being down is about the options, not removing the plugin. */
const SETTINGS = { ...PLUGINS, plugin_data_unavailable: "plugins.settings_unavailable" } as const satisfies Record<
  Codes,
  ErrorCode
>;

export function createPlugins({ api, as }: BackendClient) {
  return {
    /** The plugins Core offers, the member's installations of them, and those of plugins it offers no longer. */
    plugins: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.plugins.get(as(token, deadline)),
        PLUGINS,
        (data) => ({
          plugins: data.data,
          withdrawn: data.withdrawn,
        }),
      ),

    /** An installed plugin's UI page, to be served only into a sandboxed frame (routes/(app)/plugins). */
    pluginUi: (token: string, name: string, deadline: AbortSignal) =>
      answer(
        () => api.me.plugins({ name }).ui.get(as(token, deadline)),
        PLUGINS,
        (data) => ({
          html: data.html,
          hash: data.hash,
        }),
      ),

    /** An installed plugin's options as Core draws them, the member's value for each, and the installation they are of. */
    pluginSettings: (token: string, name: string, deadline: AbortSignal) =>
      answer(
        () => api.me.plugins({ name }).settings.get(as(token, deadline)),
        SETTINGS,
        (data) => ({
          settings: data.settings,
          values: data.values,
          version: data.version,
        }),
      ),

    /**
     * Installs a plugin, or changes its grants, to exactly `operations`, consenting to `author`, the DID the member saw.
     * `again`: they chose to add one whose removal did not finish.
     */
    installPlugin: (
      token: string,
      name: string,
      operations: readonly string[],
      author: string,
      again: boolean,
      deadline: AbortSignal,
    ) =>
      answer(
        () => api.me.plugins({ name }).put({ operations: [...operations], author, again }, as(token, deadline)),
        PLUGINS,
      ),

    removePlugin: (token: string, name: string, deadline: AbortSignal) =>
      answer(() => api.me.plugins({ name }).delete(undefined, as(token, deadline)), PLUGINS),

    /** Saves options to the installation `version` names, the one they were read from. */
    savePluginSettings: (
      token: string,
      name: string,
      version: string,
      values: Readonly<Record<string, boolean | string>>,
      deadline: AbortSignal,
    ) =>
      answer(
        () => api.me.plugins({ name }).settings.put({ version, values: { ...values } }, as(token, deadline)),
        SETTINGS,
      ),

    invokePlugin: (token: string, name: string, input: unknown, deadline: AbortSignal) =>
      answer(
        () => api.me.plugins({ name }).invoke.post({ input }, as(token, deadline)),
        PLUGINS,
        (data) => ({ outcome: data }),
      ),
  };
}
