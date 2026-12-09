// GET and POST /settings/plugins: the plugins Core offers, what the member installed, and plain forms to install one
// with the permissions they tick, or remove it. A session that has ended sends the member to sign in again. Adding a
// plugin or granting it more needs a fresh confirmation (`stepUp`), as deleting the account does: the page's script
// runs that step and sends the form again; without script the page shows the code forms (lib/server/passkey-check.ts).
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { notAllowed } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { codeCheck, confirmCodeSend, confirmMethods, passkeyCheck, passkeyOptions } from "#lib/server/passkey-check.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

const NAME = /^[a-z][a-z0-9-]{1,39}$/;

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const [read, confirm] = await Promise.all([
    services().accounts.plugins(memberOf(locals).token, locals.deadline),
    confirmMethods(locals),
  ]);
  if (read.ok)
    return { plugins: read.plugins.map((plugin) => ({ ...plugin, notAllowed: notAllowed(plugin) })), confirm };
  const code = refusalCode(read, cookies);
  error(ERROR_CODES[code].status, code);
};

export const actions: Actions = {
  passkeyOptions,
  passkeyCheck,
  confirmCodeSend,
  codeCheck,

  /** Installs the plugin with exactly the permissions ticked, or changes them. */
  install: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const name = form.get("name");
    const operations = form.getAll("operation").filter((o): o is string => typeof o === "string");
    if (typeof name !== "string" || !NAME.test(name)) return fail(400, { pluginError: messageOf("http.bad_request") });
    const done = await services().accounts.installPlugin(member.token, name, operations, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, {
        pluginError: messageOf(code),
        stepUp: code === "security.passkey_required",
      });
    }
    return { done: form.get("adding") === "yes" ? "Added. Open it with its Open button." : "Permissions saved." };
  },
  remove: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const name = (await request.formData()).get("name");
    if (typeof name !== "string" || !NAME.test(name)) return fail(400, { pluginError: messageOf("http.bad_request") });
    const done = await services().accounts.removePlugin(member.token, name, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { pluginError: messageOf(code) });
    }
    return { done: "Removed." };
  },
};
