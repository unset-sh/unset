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

/** A place in the list of what plugins stored (?after=), as backend gave it. */
const AFTER = /^[A-Za-z0-9._:~-]{1,512}$/;

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
  const given = url.searchParams.get("after");
  const after = given !== null && AFTER.test(given) ? given : null;
  const [read, stored, confirm] = await Promise.all([
    services().accounts.plugins(memberOf(locals).token, locals.deadline),
    services().accounts.pluginData(memberOf(locals).token, after, locals.deadline),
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
      valuesStay: read.valuesStay,
      /** Null when it cannot be read: the page says so, and never that there is nothing. */
      stored: stored.ok ? stored.stored : null,
      moreStored: stored.ok && stored.more,
      nextStored: stored.ok ? stored.next : null,
      storedAfter: after,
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
      return fail(400, { pluginError: messageOf("http.bad_request"), keptFor: null });
    const chosen = form.get("kept");
    const kept: "use" | "delete" | undefined = chosen === "use" || chosen === "delete" ? chosen : undefined;
    const choices = { again: form.get("again") === "yes", ...(kept === undefined ? {} : { kept }) };
    const { accounts } = services();
    const done = await accounts.installPlugin(member.token, name, operations, author, choices, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, {
        pluginError: messageOf(code),
        stepUp: code === "security.passkey_required",
        // Asked beside the plugin, with the permissions as they were ticked.
        keptFor: code === "plugins.values_kept" ? { name, author, ticked: operations } : null,
        // Backend may have stored it, or switched the plugin off, before what follows was unavailable.
        changed: code === "plugins.removal_unfinished" || code === "plugins.unavailable",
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
        changed: code === "plugins.not_removed" || code === "plugins.unavailable",
      });
    }
    return { done: "Removed." };
  },
  /** Deletes what a plugin stored in the member's own data server, installed or not. */
  deleteStored: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const key = (await request.formData()).get("key");
    if (typeof key !== "string" || key === "" || key.length > 512)
      return fail(400, { pluginError: messageOf("http.bad_request") });
    const done = await services().accounts.deletePluginData(member.token, key, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, {
        pluginError: messageOf(code),
        stepUp: code === "security.passkey_required",
        // Backend does not say whether the deletion had begun.
        changed: code === "plugins.stored_unavailable",
      });
    }
    return { done: "Deleted." };
  },
} satisfies Actions;
