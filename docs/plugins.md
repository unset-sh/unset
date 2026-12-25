# Writing a plugin

A plugin is a package of three files: `manifest.json`, one backend module and one HTML page. Members install it from
Settings > Plugins and agree to each operation it asks for; adding one, or granting it more, first asks them to confirm
it's them (passkey or code). The worked example below is a "profile log" plugin; the sample that ships in the repo is
`packages/plugins/hello`.

This page describes Core 3. The package store and the bucket it replaced are still in the code until the end of N47
([what changes, and when](current-status.md#rules-that-are-changing)).
No event comes by the clock: Core runs a plugin because its member did something, or opened its page.

Read the limits at the end first: plugins are early, and only the operator of an Unset instance can publish one today.

## The manifest

```json
{
  "$type": "sh.unset.plugin.manifest",
  "name": "profile-log",
  "version": "0.1.0",
  "author": "did:web:example.com",
  "core": "^3.0.0",
  "title": "Profile log",
  "description": "Tells you when your profile was changed, and remembers when that last was.",
  "operations": [
    "sh.unset.plugin.storage.read",
    "sh.unset.plugin.storage.write",
    "sh.unset.plugin.notify",
    "sh.unset.plugin.event.profileChanged"
  ],
  "backend": "backend.js",
  "ui": "ui.html"
}
```

`packages/plugin-contract/manifest.ts` (`parseManifest`) is the rule. `name` is `[a-z][a-z0-9-]{1,39}`; `version` is
exactly `MAJOR.MINOR.PATCH`; `author` is a DID that fits a record key, so a `did:web` names no port; `core` is a semver range that must take in `CORE_VERSION` (3.0.0);
`title` and `description` are plain text with no control characters; `backend` ends in `.js` and `ui` in `.html`, each a
lowercase path of `[a-z0-9-]` segments (no underscores). `operations` names each operation once. A field Core does not know is refused, so a manifest written for a
newer Core fails loudly instead of losing options. A refusal names only the first bad field.

## Operations

Each one is a lexicon in `packages/lexicons/lexicons/sh/unset/plugin/` and has a plain-words line the member agrees to
(`packages/plugin-contract/operations.ts`):

| Operation                              | The member agrees to                         |
| -------------------------------------- | -------------------------------------------- |
| `sh.unset.plugin.profile.read`         | Read profiles you can see, your own included |
| `sh.unset.plugin.storage.read`         | Read what it stored for you                  |
| `sh.unset.plugin.storage.write`        | Store data for you                           |
| `sh.unset.plugin.notify`               | Send you notifications                       |
| `sh.unset.plugin.settings.read`        | Read the options you set for it              |
| `sh.unset.plugin.bookmark.add`         | Save things to your bookmarks                |
| `sh.unset.plugin.event.profileChanged` | Run when you change your profile             |

The `event.*` entry is not called; Core runs your backend for it, with `{ $type, at }` as input. `at` is when the member
saved their profile, and nothing else is said: call `profile.read` for the new one. Switch on `input.$type`.

- **It says that something changed, not how often.** Several saves close together may reach you as one event, whose `at` is
  the time of any one of them. A run for the last save starts after it, so what `profile.read` answers then includes it.
  Never count events, and never take one for a single save.
- **An event is best effort.** It usually arrives within seconds. One raised while Core's queue is away is lost, so read
  the current state when it matters.
- **One that Core queued is tried several times, and may arrive more than once.** Core starts it again after a run that
  was cut off or could not start, up to five starts in all, and then gives it up. The same event, with the same `at`,
  can also run again after a run that finished, when Core stopped before it had noted that. Make what your backend does safe
  to repeat: keep the last `at` you handled in storage, for example. Core does not repeat a run because your code threw.
- **It waits for the member's other run.** A member has one run at a time, so when their change reaches two plugins, or their
  page has a run going, the event is asked for again every second. That costs none of the five starts for about seven and
  a half minutes, counted from the first time it had to wait, or until the event is an hour old. Other members' events run
  meanwhile.
- **It waits for a copy of Core that has your package.** While a new image is rolled out, a copy without the approved
  package leaves the event for another, for seven and a half minutes at most, and then gives it up.
- **A notice without a `dedupeKey` is kept once for an event.** When the event runs again, its first notice, its second and
  so on are answered as sent and not shown again, whatever their text.
- **It is for the installation it was raised for.** When the member removed or switched off the plugin, or saved its
  permissions again, before the run started, the event runs nothing. The next event does.

Core refuses a package that lists an operation not in this table.

## Options

A manifest may list up to 16 `settings`; Core draws them above the plugin's page and stores what the member picks.
Each has a `key` (`[a-z][a-zA-Z0-9]{0,39}`), a `label`, an optional `description` and a `kind`:

```json
"settings": [
  { "key": "quiet", "label": "Quiet hours", "kind": "toggle" },
  { "key": "city", "label": "City", "kind": "text", "maxLength": 60 },
  { "key": "tone", "label": "Tone", "kind": "choice", "choices": ["calm", "bold"] }
]
```

The backend reads them with `core.call("sh.unset.plugin.settings.read", {})`, which answers `{ values }` with every key
filled in: a toggle the member never set is `false`, text is `""`, a choice is its first entry. Options live with the
plugin's storage and count toward its size limit. A form saves only to the installation it was opened with: once the
plugin was added again or its permissions changed, it is refused and nothing is saved. One form takes 16 KiB: sixteen
texts of 200 characters fit in any script, sixteen of 500 may not, and then the member is told that it is too large and
nothing is saved. `packages/plugin-contract/settings.ts` is the rule.

## The backend

One bundled ES module whose default export is `(input, core) => result` (`packages/plugin-sdk`). Input and result are
JSON. `core.call(operation, input)` is typed: a wrong operation name or input is a compile error. It answers
`{ ok: true, value }`, where `value` is what the operation's lexicon says and `{}` when it has nothing to say (`notify`,
`storage.write`, `bookmark.add`), or `{ ok: false, error }` with `error` one of `undeclared` (not in your manifest), `invalid`,
`denied` (the member did not grant it, or changed or removed your plugin since the run began), `not_found`, `too_large`, `rate_limited`, `unavailable`.
Handle `denied` on every call: a run goes on only under the choices it began with, so any change the member saves, even
one that grants more, ends what that run may still do. The next run has the new choices.

`unavailable` means Core could not say how the call ended, not that nothing happened: a write that took longer than 5
seconds may have been made. Read the value again before you repeat a write that must not happen twice. Every other
error means nothing was changed.

```ts
import type { Backend } from "@unset-sh/plugin-sdk";

export const backend: Backend = async (input, core) => {
  // The event arrives as { $type, at }, and so can anything the page sends. Treat both as untrusted.
  const at = (input as { at?: string } | null)?.at;
  if (typeof at !== "string") return { error: "unknown input" };
  const sent = await core.call("sh.unset.plugin.notify", {
    text: "Your profile was changed.",
  });
  return sent.ok ? { sent: true } : { sent: false, error: sent.error };
};
export default backend;
```

Storage values are objects, not strings or numbers; a key matches `[A-Za-z0-9._:-]{1,128}` (a bad key fails at run
time with `invalid`, not at compile time). To send at most once every N hours, keep a last-sent
time in storage, read it on each run and write it back after notifying. The sample that ships in the repo is
`packages/plugins/hello`: only its bundled `backend.js` is in the folder. It greets the member by name, counts greetings in
storage, and sends a notice or bookmarks the member's own page on request. Its one option has it send a notice when the member's
profile has changed.

A notice may say more than its text:

```ts
await core.call("sh.unset.plugin.notify", {
  text: "2 reminders are due",
  topic: "Reminders", // shown after your title: "Profile log · Reminders"
  href: "due?list=7", // the member's inbox opens your page, and your page opens with this as its location hash
  dedupeKey: "due", // replaces your earlier notice with this key, which moves to the top as unseen
});
```

`text` and `topic` are one line each and not empty, `href` is 1 to 200 of `A-Za-z0-9-._~/?=&%`, `dedupeKey` 1 to 64 of `A-Za-z0-9-._:`; anything else answers `invalid`. Every
notice opens your page; read `location.hash` in `ui.html` to go to the place. Replacing a notice still counts toward
the hourly limit, which is per plugin whatever the topic.

A plugin may add to the member's bookmarks: a record by its at:// address with a DID, a page or card
shared with fewer people by its full address in its space, or an `http` or `https` link.

```ts
await core.call("sh.unset.plugin.bookmark.add", { subject: "at://did:plc:…/app.bsky.feed.post/3l…" });
```

Adding is all it can do: a plugin cannot list or remove bookmarks, and the answer is the same whether or not the address
was saved before. Making the same call again in one run, after `unavailable`, is safe: it stays one bookmark. An address
unset cannot save answers `invalid`. The member's 1,000 bookmarks are shared by them and
every plugin (past it `too_large`), and a plugin may save 30 an hour for each member (`rate_limited`). What you saved is
the member's, and stays when they remove your plugin.

What your plugin stored goes too. One thing can stay: when its very first write is still on its way as the member removes
it, an empty object may be left in Core's store. It holds none of your values, but its name holds the member's DID. It goes
when their account is erased, unless Core no longer offers the plugin by then.

Bundle it with `bun build backend.ts --format=esm --outfile=backend.js`. One file, default export, no `node:` imports.

## The page

`ui.html` runs in an iframe with `sandbox="allow-scripts"`: no cookies, an opaque origin, and a policy under which it
loads and sends nothing (what that leaves open is under [Known limits](#known-limits)). It cannot take its frame to
another address, and opens in that frame only. Once the frame has loaded, its parent sends one `{ type: "port" }` message carrying a `MessagePort` and no data. Wait for it, then talk
to your backend only over that port:

```js
const core = new Promise((resolve) => {
  const take = (event) => {
    if (event.source !== parent || event.data?.type !== "port" || event.ports.length !== 1) return;
    removeEventListener("message", take);
    resolve(event.ports[0]);
  };
  addEventListener("message", take);
});
core.then((port) => {
  port.onmessage = (event) => {
    if (event.data?.type !== "result") return;
    const outcome = event.data.outcome; // { ok: true, value } or { ok: false, error }
  };
  port.postMessage({ type: "invoke", id: 1, input: { action: "get" } });
});
```

Messages posted to the parent window are ignored. The port comes once for each opening of the page: a page that loads
itself again gets no other, so keep it and draw anew instead of calling `location.reload()`.

A page's `invoke` runs only the plugin the page was opened with: the member's installation and the approved package at
that moment. Once either is another, as after an update, a new permission or another author's plugin under the name, the
page is answered `unavailable` and nothing runs; unset asks the member to reload.

Every `invoke` is a full backend run (see limits). The page has no shared styling and needs JavaScript.

Content another site serves (a player, a live widget, a map layer, a picture Unset does not proxy) never loads in a
plugin's page. Core shows it only through its own gate (`apps/web/src/lib/outside-content/`), which follows
the member's "Content from other sites" choice: always, click to load (the default), or never. Until the member loads
it, nothing is requested from that site.

## Build, test and package

- **Check.** `unset-plugin validate <folder>` (from `@unset-sh/plugin-sdk`) reads the folder as Core will and says why it would
  refuse it. It also refuses a page that names WebRTC, a preconnect or a DNS prefetch.
- **Test.** `fakeCore({ manifest, granted })` from `@unset-sh/plugin-sdk/testing` answers every operation as Core does for one
  member, from memory: it checks inputs against their lexicons, refuses undeclared and ungranted operations, keeps
  storage and options, and records `calls` and `notices`. It grants nothing you do not list in
  `granted`: pass `manifest.operations` for a member who agreed to everything. Pass `profile`, `stored` or `settings` to set the
  scene. `packages/plugins/hello/backend.test.ts` is an example.
- **Run in the real isolate.** `unset-plugin-dev <folder> '{"action":"get"}'` (from `@unset-sh/plugin-runner`) runs the backend once in
  workerd against the fake Core and prints each call and its answer, your `console.log` output, the error and stack of
  a failed run, the outcome, and what was stored or sent. It needs nothing else running.
- **Package id.** `bun deploy/services/unset/plugin-store/publish.ts <folder> --print` prints the id without uploading.
- **Install.** The operator adds the id to `PLUGIN_PACKAGES` in the environment's compose file and uploads the files
  with `publish.ts`. There is no submission or review flow. A new version is a new id; the first package listed for a
  name wins. A member keeps their grants across versions, by the same author and with no new consent, and new operations
  are not granted until the member ticks them in Settings > Plugins.
- **Consent that lapses.** At startup and once an hour the API settles every consent with the plugins Core approved
  (`apps/api/src/modules/plugins/consents.ts`). An operation the plugin stopped asking for leaves the consent, so a later
  version that asks again is given it only by the member. A plugin that is no longer approved is marked: when it comes
  back it is off until the member adds it again, and what it stored is kept for it. Where either takes storing away, the
  same pass has the member's data server refuse what the plugin was still storing. A server that is away is told at a later
  pass, for a day at most (`plugin_installation.writes_ending`); no write lasts that long. While a package cannot be read
  nothing is marked. After a restored backup every installation is marked the same way and every plugin is switched
  off for everyone (`packages/db/src/plugin-restore-cli.ts`), because the backup may hold a permission taken back since,
  or an approval withdrawn since. That holds for a plugin the backup knows nothing of as well: the restore
  is on record (`app.plugin_restore`), and from then on a plugin with no approval is off. An operator approves each plugin again before anyone can use it.
- **Author.** Settings > Plugins shows each plugin's author beside its name: the handle when it resolves back to the
  `author` DID, the DID otherwise. An installation keeps the author the member consented to; a version by another
  author runs nothing, and its page does not open, until the member adds it again with a fresh confirmation. What the
  earlier author's plugin stored and its options are then deleted first: the new one starts with
  nothing, and while that deletion fails it stays off. Core switches the plugin off, deletes, then switches it on. If
  Core stops between deleting and switching on, what the first author's plugin kept is gone and the plugin is off, still
  under the first author; adding it again finishes. Settings sends the author the member was shown, and Core records it
  only if the plugin offered is still by that author, checked in the installation's turn. An installation that names no
  author, from before Core kept one, counts as another author's: it is off, and adding it deletes what it kept.
- **Taking back and removing.** A permission the member takes back is gone once Postgres has the change, which is
  one write and is all or nothing. A run that waits for its place then does not start, and what one under way works out
  reaches nobody, as after a removal. Taking back storing also ends what the plugin was still storing in the member's
  data server. While that server cannot be told it answers 503, and saving the same permissions again finishes it. Removing answers 204 only once the plugin and what it stored are gone, and 404 when it
  was not installed. A removal that cannot finish answers 503 and leaves the plugin off; Settings then says so and offers
  to try again. Saving permissions does not turn it on (`removal_unfinished`): the member has to choose to add it again,
  and what it kept is deleted first. An API running without plugins cannot reach the stored values, so there a removal
  always ends that way. Settings also lists an installed plugin Core no longer offers, with only its Remove button.
- **Stored values.** The API starts with plugins only when it also has its key to their stored values
  (`PLUGIN_DATA_ACCESS_KEY_FILE`, `PLUGIN_DATA_SECRET_KEY_FILE`): without it, nothing could be deleted.

## Values in the member's own data server

`PLUGIN_VALUES=space` keeps what plugins store with the member instead of in unset's bucket; both staging
environments set it. Sign-in asks for the permission (`PLUGIN_SPACES_SCOPE` in
`apps/api/src/libs/atproto/oauth/scopes.ts`); a member who signed in before it did has to sign in again before a plugin
can store anything for them. Values already in the bucket are not moved, and
plugins no longer see them; while the API has its key to the bucket they stay in the member's export, and go when the
member removes the plugin or their account ends. With it on:

- Each plugin of each author has one personal space, `sh.unset.space.plugin`, whose key is `<name>:<author DID>`. A value
  is a record of `sh.unset.plugin.value` under `k.<key>`; the member's options are under `settings`.
- Another app the member gave access to can make or open such a space. So the rules of a space are read before each value is
  stored there ([spaces](protocol/spaces.md#a-spaces-rules-are-read-before-each-write)). In one that others can read
  nothing is stored, the plugin's write fails, and the member is told. Their values can still be read and deleted.
- What a plugin may do stays in Postgres alone. Nothing read from a space gives a permission.
- A read asks for that one value and the fence, for no other value. It answers nothing while a deletion is on record, or
  when the space has values and no fence.
- A write reads the space's fence, asks Postgres whether the plugin still may, and sends the value and the next fence in
  one batch, so a write that a removal or a deletion overtook is refused. Two plugins never share a fence.
- All of a member's plugins together may write 100 times an hour (`VALUE_WRITES_PER_HOUR`), a small part of what the data
  server allows the account; past it a write answers `rate_limited`. The options the member saves have a count of their
  own, 50 an hour, so no plugin can keep them from saving.
- Removing a plugin leaves its values, and passes the fence of its space first, so a write that was still on its way does
  not arrive afterwards. While the member's data server cannot be reached the removal is not finished: the plugin is off,
  and Settings offers to try again. Settings > Plugins lists them with a button to delete them, for a plugin that is
  gone from the catalogue and with the runner off too. Adding the plugin again asks whether it gets them back.
- Removing a plugin, the list in Settings and a deletion ask for keys and never for values, so they also work on a space
  that holds more than unset reads at once, as when another app filled it. A deletion takes 190 records in each batch. The
  data server's own limit, 5,000 points an hour with one for each record deleted, stops a deletion of more than that; what
  is gone stays gone, and asking again goes on with the rest.
- A deletion goes on for a minute at most, and is on record in `app.plugin_deletion` until nothing is left. Until then the plugin stores and reads nothing and
  cannot be added, and Settings says that not all of it is deleted. That holds also when an erasure that stopped, or
  another app, took the values or the whole space meanwhile: Settings still lists the deletion, and asking again makes
  the fence anew, passes it and ends the deletion. A try goes on only while the deletion it began is the one on record,
  so one that a later try overtook leaves what the plugin stored since.
- Deleting the account takes a space's fence before its values. When that stops in between, the values left count as a
  deletion that is unfinished: they are in the export, no plugin reads or adds to them, and the next try of the erasure
  or the member's own button in Settings deletes them.
- Another app can write a record there without the value it has to hold. A plugin that reads or writes under that key is
  answered `unavailable`, and the record is not written over; its other keys work. The data export says that some of that
  plugin's are missing, and deleting what the plugin stored takes that record too.
- The data export has each such space. When one cannot be read it says the plugin spaces are unavailable. When the
  data server does not say that its list of one space ended, the export has what it named and says that some of that
  plugin's may be missing; a deletion or a write is refused then. Both
  Settings and the export read four spaces at a time: unfinished deletions first, then those that can be a plugin's.
  Settings shows 100 (`MAX_KEPT_SPACES`) and goes on with the next part. The export reads at most 1,000
  (`MAX_EXPORTED_SPACES`), and begins no other after 14 seconds or about 16 MB. When there is more, as when another app
  made thousands, it has what was read and says that it is not all.

`apps/api/src/wiring/plugin-spaces.check.ts` (`bun run check:pds`) holds this to a real data server.

## Approving a plugin, and switching it off for everyone

The database login `plugin_operator` can add these rows and nothing else. Its password is in the file
`pg_plugin_operator_password`, given to the migration. An empty file says that nobody logs in with it, as every environment
here does today: to take the login away again, empty the file and run the migration. A session already open stays open. When
a run has set a password and a later one finds no file, that run stops with `password_file_missing` and changes no password, so
a mount somebody forgot neither switches the login off nor leaves an old password on. Set it only through that file: a
password given by hand is not known to the migration, which takes it away.

Two commands, run with that login, or with `PG_USER=migrator` where it has no password:

- `bun packages/db/src/plugin-switch-cli.ts on <author DID> <plugin> <package id> --by <operator> --reason <text>` approves
  that one package. The id is the `hash` in `packages/plugins/approved.json`. The command refuses an author, plugin and id that are not
  together in that file of the image it runs in, so run it from the image whose plugin you approve.
  Read the package's page first: `unset-plugin validate` finds WebRTC, a preconnect and a DNS prefetch only where they are plainly
  written, and nothing else stops them.
- `bun packages/db/src/plugin-switch-cli.ts off <author DID> <plugin> --by <operator> --reason <text>` switches the plugin
  off everywhere, whatever its package. It needs no list.

These commands are the only way to add such a row. The check against the list is the command's, not the database's: do
not write rows by hand with that login. A row for an id in no image's list lets nothing run with `PLUGIN_SOURCE=bundle`,
since the API offers only the packages in its own image.

Each is a row of `app.plugin_switch` with who, why, when and the database login, and the rows are the audit: the API's own
login can only read them. The last row counts. Every API process compares the package in its own image with the approved id
at each check, so nothing is restarted, and approving a correction stops the version before it in every image. With
`PLUGIN_SOURCE=bundle` a plugin nobody approved is off. With the package store it runs, as `PLUGIN_PACKAGES` names it.

A new version therefore needs its own approval once it is deployed; until then it is off. An API built before this rule
does not read the approval: see [going back](../deploy/README.md#go-back-to-an-earlier-image-with-plugins).

While a plugin is off, or another package is the approved one:

- No run starts, no page opens and no option is saved. The plugin is listed as switched off and cannot be added or
  given more.
- A run under way has its next call refused and is then stopped. One that calls nothing more ends by itself, within the
  run limit. Either way its result is dropped. A call Core had already allowed when the switch was made may still finish.
- An event waiting in the queue is not run, nor is it once the plugin is on again; a run under way does not go on either.
- Members can still take back permissions, export what it stored and remove it.

While the switch cannot be read, calls answer `unavailable`.

## Approved packages in the image

The API's image also carries the plugins in `packages/plugins`, as listed in `packages/plugins/approved.json`: folder,
author, name, version and package id. With `PLUGIN_SOURCE=bundle` the API offers those instead of the package store's; both staging
environments set it. A package that differs from its line in the list in any byte, or that the list does not name,
is not offered, and the API logs `plugin.package_refused`; the others stay. After changing a plugin, print its new id with
`publish.ts <folder> --print` and put it in the list: `apps/api/src/libs/plugin-bundle/index.test.ts` fails until the two
agree, and when a new plugin's files are missing from the image.

## Where the plugin code lives

| Folder                                                                                                            | Role                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `packages/plugin-contract`                                                                                        | Manifest rules, operations, limits and consent lines                                                                         |
| `packages/plugin-sdk`                                                                                             | The types a plugin backend is written against                                                                                |
| `packages/lexicons/lexicons/sh/unset/plugin`                                                                      | The `sh.unset.plugin.*` operation and event lexicons                                                                         |
| `apps/plugin-runner`                                                                                              | Runs each backend call in a workerd process of its own                                                                       |
| `packages/plugins/hello`                                                                                          | The sample plugin                                                                                                            |
| `apps/api/src/modules/plugins`                                                                                    | Runs, call checks, install and remove ordering, events, and a member's plugin routes: offered, install, remove, UI page, run |
| `apps/api/src/modules/plugins/plugin-events.ts`, `apps/api/src/wiring/plugin-events.ts`                           | The background job that runs plugins for an event                                                                            |
| `apps/api/src/libs/plugin-sandbox`                                                                                | The API's connection to the runner, which also carries a run's calls to Core                                                 |
| `apps/api/src/libs/plugin-store`                                                                                  | Reads package files by hash from the store and holds the catalog (`PLUGIN_PACKAGES`)                                         |
| `apps/api/src/libs/plugin-bundle`                                                                                 | Reads the approved packages in the image (`PLUGIN_SOURCE=bundle`)                                                            |
| `apps/api/src/libs/postgres/plugin-switch.ts`, `packages/db/src/plugin-switch-cli.ts`                             | Whether a plugin is switched off for everyone, and the command that does it                                                  |
| `apps/api/src/libs/plugin-data`                                                                                   | Plugins' stored values in the `plugin-data` bucket                                                                           |
| `apps/api/src/libs/postgres/plugin-installations.ts`                                                              | Members' installations and grants                                                                                            |
| `apps/web/src/routes/(app)/plugins`                                                                               | The page that shows an installed plugin's UI                                                                                 |
| `apps/web/src/routes/(app)/settings/plugins`                                                                      | Settings > Plugins: install, grants, options                                                                                 |
| `deploy/services/rustfs/plugin-store`, `deploy/services/rustfs/plugin-data`, `deploy/services/unset/plugin-store` | The storage accounts and policies for packages and data, and `publish.ts`                                                    |

## Publishing model

Only the operator publishes plugins. The operator's hash allowlist, `PLUGIN_PACKAGES`, read by
`apps/api/src/libs/plugin-store/catalog.ts`, is the model until outside authors exist. There is no submission or
review flow, and manifest signing waits for outside authors.

To switch plugins off, unset `PLUGIN_RUNNER_URL` and leave the other `PLUGIN_*` settings. A member's data export and the
end of their account still read and delete what plugins stored, through the same store and key. Where the store or the key
is missing, an export of a member with a plugin fails and their deletion stays unfinished until it is back.

## Known limits

- **No outside authors yet.** `@unset-sh/plugin-sdk`, `plugin-contract` and `lexicons` are prepared for npm (public, no
  token to install) but not published; Alex publishes them by hand. In each package, in the order lexicons,
  plugin-contract, plugin-sdk, run `bun run build`, then `cd dist && bun publish`. The build writes `dist/package.json`
  (from `publishConfig`), because Bun 1.5.0's `bun publish` does not apply `publishConfig` exports and the monorepo keeps
  importing sources. Until then a plugin has to live in this monorepo. The contract and the SDK are both MIT.
- **Errors reach only the dev runner.** On a real instance any throw, bad module, `node:` import or non-JSON result is
  `{ ok: false, error: "failed" }`, and `console.log` goes nowhere; run it through `unset-plugin-dev` to see why. A function
  returning `undefined` gives `{ ok: true, value: null }`. A package refusal on an instance is a server log line the
  author never sees.
- **Run limits** (`LIMITS` in `packages/plugin-contract/operations.ts`, and `apps/plugin-runner/src/workerd.ts` for the answer size): 10 s per run, 50 Core
  calls per run, 1 run at a time per member, 2 of one plugin and 4 in all, 4 of a member's Core calls and 32 in all worked on at once in each API process, 256 KiB stored per member per plugin, 10 notices per plugin per member
  per hour, an answer of at most 1 MiB, page input of at most 16 KiB. Notify text is 140 graphemes, meant as one line.
- **A run waits its turn, for a few seconds.** For the member's other run up to 3 s when a page asked, then for a place at the runner up to
  4 s, first come first served; then it answers `unavailable`. A call past the member's 4 waits within its own 5 s. So one member,
  however slow their data server is, leaves a plugin to the others, but members who work together can still make them wait:
  two fill one plugin's places, four fill all of them.
- **A plugin's page can reach a server past its policy.** No browser enforces a policy directive on WebRTC: in Chromium
  156, WebKit 27.2 and Firefox 146 an `RTCPeerConnection` reaches any address, from a frame the page makes as well, and tells
  it the member's IP address and whatever the page puts in. In WebKit a preconnect does too. CSP's `webrtc 'block'`
  changed nothing in Chromium and WebKit, and only Chromium enforces the `Connection-Allowlist` header. What holds is that only approved packages run and that their page is read first.
- **A notice cannot be withdrawn**, only replaced through its `dedupeKey`, and the plugin cannot see whether it was read.
- **Options are simple.** A toggle, one line of text or a fixed choice; no numbers, lists or per-option validation.
- **Few events, no network, little member content.** The one event is a profile change. The isolate has no outbound network. The
  only member data a plugin can read is a profile, through `profile.read`.
- **The backend does not know who it runs for** unless it calls `profile.read` and the member granted it.
- **No communities, cards or marketplace.** The contract has no operation for them (the roadmap calls a marketplace research).
