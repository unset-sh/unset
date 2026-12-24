// GET /plugins/<name>: the plugin's page, for the member who has it enabled. Its `invoke` action runs the plugin's
// backend with the input its frame sent, and answers the outcome for the page to pass back to the frame. It names what
// the page was opened with (`opened`): a plugin added, changed or updated since runs nothing for it. `?at=` is a
// place in the plugin's page, as its notices name one; the frame opens with it as its location hash. The page also
// draws the plugin's options (its manifest's `settings`), which the `settings` action saves.
import { single } from "#lib/server/sign-in/sign-in.ts";
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { isOpenable, notAllowed } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { INSTALLATION_FIELD, settingField } from "#lib/plugins/settings-fields.ts";
import { asPlace } from "#lib/server/plugin-frames.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, url, locals, cookies }) => {
  const read = await services().accounts.plugins(memberOf(locals).token, locals.deadline);
  if (!read.ok) {
    const code = refusalCode(read, cookies);
    error(ERROR_CODES[code].status, code);
  }
  const plugin = read.plugins.find((p) => p.name === params.name && isOpenable(p));
  if (plugin === undefined) error(404, "plugins.not_found");
  const options = await services().accounts.pluginSettings(memberOf(locals).token, plugin.name, locals.deadline);
  if (!options.ok) refusalCode(options, cookies);
  return {
    name: plugin.name,
    title: plugin.title,
    ui: plugin.ui,
    opened: plugin.installation?.opened ?? "",
    at: asPlace(url.searchParams.get("at")),
    settings: options.ok ? options.settings : null,
    values: options.ok ? options.values : {},
    version: options.ok ? options.version : "",
    notAllowed: notAllowed(plugin),
  };
};

export const actions = {
  settings: async ({ params, request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    // The installation the form was drawn for: the one there now may be another author's.
    const version = single(form, INSTALLATION_FIELD) ?? "";
    if (version === "") return fail(409, { settingsError: messageOf("plugins.settings_changed") });
    const read = await services().accounts.pluginSettings(member.token, params.name, locals.deadline);
    if (!read.ok)
      return fail(ERROR_CODES[refusalCode(read, cookies)].status, {
        settingsError: messageOf(refusalCode(read, cookies)),
      });
    // A box left unticked sends nothing: off. Any other option sends its value, which the API checks.
    const values = Object.fromEntries(
      read.settings.map(({ key, kind }) => {
        const field = settingField(key);
        return [key, kind === "toggle" ? form.has(field) : (single(form, field) ?? "")];
      }),
    );
    const saved = await services().accounts.savePluginSettings(
      member.token,
      params.name,
      version,
      values,
      locals.deadline,
    );
    if (!saved.ok) {
      const code = refusalCode(saved, cookies);
      return fail(ERROR_CODES[code].status, { settingsError: messageOf(code) });
    }
    return { settingsSaved: true };
  },
  invoke: async ({ params, request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const opened = single(form, "opened") ?? "";
    if (opened === "") return fail(409, { error: messageOf("plugins.changed"), changed: true });
    let input: unknown;
    try {
      input = JSON.parse(single(form, "input") ?? "null");
    } catch {
      return fail(400, { error: messageOf("http.bad_request") });
    }
    const ran = await services().accounts.invokePlugin(member.token, params.name, input, opened, locals.deadline);
    if (!ran.ok) {
      const code = refusalCode(ran, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code), changed: code === "plugins.changed" });
    }
    return { outcome: ran.outcome };
  },
} satisfies Actions;
