// GET and POST /settings/plugins: the plugins Core offers and what the member installed, with plain forms to install
// (with ticked permissions) or remove. Adding or granting more needs a fresh confirmation (`stepUp`), as account deletion does.
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { authorLabel, isOpenable, isRemovalUnfinished, notAllowed } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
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
    return {
      plugins: read.plugins.map((plugin) => ({
        ...only(
          plugin,
          "name",
          "version",
          "title",
          "description",
          "author",
          "operations",
          "installation",
          "switchedOff",
        ),
        notAllowed: notAllowed(plugin),
        by: authorLabel(plugin),
        openable: isOpenable(plugin),
        unfinished: isRemovalUnfinished(plugin),
      })),
      withdrawn: read.withdrawn.map((plugin) => only(plugin, "name", "author", "enabled")),
      confirm,
    };
  const code = refusalCode(read, cookies);
  error(ERROR_CODES[code].status, code);
};

export const actions = {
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
    const author = form.get("author");
    if (typeof name !== "string" || !NAME.test(name) || typeof author !== "string")
      return fail(400, { pluginError: messageOf("http.bad_request") });
    const again = form.get("again") === "yes";
    const { accounts } = services();
    const done = await accounts.installPlugin(member.token, name, operations, author, again, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, {
        pluginError: messageOf(code),
        stepUp: code === "security.passkey_required",
        changed: code === "plugins.removal_unfinished",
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
      return fail(ERROR_CODES[code].status, {
        pluginError: messageOf(code),
        changed: code === "plugins.not_removed",
      });
    }
    return { done: "Removed." };
  },
} satisfies Actions;
