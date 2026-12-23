// The member's plugins over the internal API (apps/api modules/plugins).
import type { ErrorCode } from "../../errors/index.ts";
import type { AccountWrites } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, type CodesOf, mapped } from "./responses.ts";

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
  invalid_request: "plugins.not_found",
  failed: "plugins.unavailable",
  passkey_required: "security.passkey_required",
  sign_in_again: "plugins.sign_in_again",
  setting_invalid: "plugins.setting_invalid",
  settings_too_large: "plugins.settings_full",
} as const satisfies Record<Codes, ErrorCode>;

/** Reading or saving options: the store being down is about the options, not removing the plugin. */
const SETTINGS = { ...PLUGINS, plugin_data_unavailable: "plugins.settings_unavailable" } as const satisfies Record<
  Codes,
  ErrorCode
>;

export function createPlugins({ api, as }: BackendClient) {
  const writes: Pick<AccountWrites, "installPlugin" | "removePlugin" | "savePluginSettings" | "invokePlugin"> = {
    installPlugin: (token, name, operations, author, deadline) =>
      call(async () => {
        const result = await api.me.plugins({ name }).put({ operations: [...operations], author }, as(token, deadline));
        if (result.error) return mapped(result.error, PLUGINS);
        return { ok: true };
      }),

    removePlugin: (token, name, deadline) =>
      call(async () => {
        const result = await api.me.plugins({ name }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PLUGINS);
        return { ok: true };
      }),

    savePluginSettings: (token, name, values, deadline) =>
      call(async () => {
        const result = await api.me.plugins({ name }).settings.put({ values: { ...values } }, as(token, deadline));
        if (result.error) return mapped(result.error, SETTINGS);
        return { ok: true };
      }),

    invokePlugin: (token, name, input, deadline) =>
      call(async () => {
        const result = await api.me.plugins({ name }).invoke.post({ input }, as(token, deadline));
        if (result.error) return mapped(result.error, PLUGINS);
        return { ok: true, outcome: result.data };
      }),
  };
  return {
    /** The plugins Core offers and the member's installations of them. */
    plugins: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.plugins.get(as(token, deadline)),
        PLUGINS,
        (data) => ({
          plugins: data.data,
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

    /** An installed plugin's options as Core draws them, and the member's value for each. */
    pluginSettings: (token: string, name: string, deadline: AbortSignal) =>
      answer(
        () => api.me.plugins({ name }).settings.get(as(token, deadline)),
        SETTINGS,
        (data) => ({
          settings: data.settings,
          values: data.values,
        }),
      ),
    ...writes,
  };
}
