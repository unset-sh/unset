// The member's plugins over the internal API (apps/api modules/plugins).
import type { ErrorCode } from "../../errors/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, type CodesOf } from "./responses.ts";

type Route = Api["me"]["plugins"];
type Stored = Api["me"]["plugin-data"];
type Codes = CodesOf<
  | Route["get"]
  | Route[":name"]["put"]
  | Route[":name"]["delete"]
  | Route[":name"]["ui"]["get"]
  | Route[":name"]["invoke"]["post"]
  | Route[":name"]["settings"]["get"]
  | Route[":name"]["settings"]["put"]
  | Stored["get"]
  | Stored[":key"]["delete"]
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
  values_kept: "plugins.values_kept",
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

/** Running a plugin from its page: another installation or package than the page shows. */
const RUN = { ...PLUGINS, installation_changed: "plugins.changed" } as const satisfies Record<Codes, ErrorCode>;

/** What plugins stored in the member's own data server: it being away is about that, not removing a plugin. */
const STORED = { ...PLUGINS, plugin_data_unavailable: "plugins.stored_unavailable" } as const satisfies Record<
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
          valuesStay: data.valuesStay,
        }),
      ),

    /**
     * What plugins stored in the member's own data server, installed or not, from `after` on; `more` when there is more
     * than that, which is asked for after `next`.
     */
    pluginData: (token: string, after: string | null, deadline: AbortSignal) =>
      answer(
        () => api.me["plugin-data"].get({ ...as(token, deadline), query: after === null ? {} : { after } }),
        STORED,
        (data) => ({ stored: data.data, more: data.more, next: data.next ?? null }),
      ),

    /** Deletes what is stored under one of the keys `pluginData` gave. */
    deletePluginData: (token: string, key: string, deadline: AbortSignal) =>
      answer(() => api.me["plugin-data"]({ key }).delete(undefined, as(token, deadline)), STORED),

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
     * `kept`: what to do with what this plugin stored before, once the member was asked (`plugins.values_kept`).
     * `again`: they chose to add one whose removal did not finish.
     */
    installPlugin: (
      token: string,
      name: string,
      operations: readonly string[],
      author: string,
      choices: { readonly kept?: "use" | "delete"; readonly again?: boolean },
      deadline: AbortSignal,
    ) =>
      answer(
        () => api.me.plugins({ name }).put({ operations: [...operations], author, ...choices }, as(token, deadline)),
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

    /** Runs the plugin a page shows: `opened` is what the list gave with that page's UI; any other is `plugins.changed`. */
    invokePlugin: (token: string, name: string, input: unknown, opened: string, deadline: AbortSignal) =>
      answer(
        () => api.me.plugins({ name }).invoke.post({ input, opened }, as(token, deadline)),
        RUN,
        (data) => ({ outcome: data }),
      ),
  };
}
