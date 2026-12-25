// The plugin routes through the internal API, over the real operations (modules/plugins) with in-memory ports: who may
// install and use a plugin, and what each refusal answers.
import { describe, expect, test } from "bun:test";
import type { Decision } from "../../shared/authz/index.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Manifest } from "@unset-sh/plugin-contract";
import { createPlugins, type InstallationState, type RunCall } from "./broker.ts";
import { createSpaceValues } from "./space-values.ts";
import { heldAs, heldMap, memoryData, memoryDeletions, memorySpaces, versionOfSaved } from "./test-ports.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";

/** Core's bookmark operation for a test that calls it not. */
const noBookmarks = {
  saveBookmark: async () => "invalid" as const,
};

const AUTHOR = "did:web:unset.sh";
const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const HELLO: Manifest = {
  $type: "sh.unset.plugin.manifest",
  name: "hello",
  version: "1.0.0",
  author: "did:web:unset.sh",
  core: "^3.0.0",
  title: "Hello",
  description: "Greets you.",
  operations: ["sh.unset.plugin.profile.read"],
  backend: "backend.js",
  ui: "ui.html",
  settings: [],
};

const UI = "<p>hello</p>";
const UI_HASH = new Bun.CryptoHasher("sha256").update(UI).digest("hex");
const BACKEND_HASH = "b".repeat(64);

type Gate = "no_session" | "sign_in_again" | "passkey_required" | null;

/** The member's data server, with something this author's plugin and another author's one stored there before. */
function spaceValues() {
  const memory = memorySpaces();
  /** What happens before a plugin's write is counted. */
  const count = { before: async () => {} };
  const values = createSpaceValues({
    ...memory,
    ...memoryDeletions(),
    countWrite: async () => {
      await count.before();
      return true;
    },
  });
  const store = (author: string, value: object) =>
    values.store.write(ME, { author, name: "hello" }, "k", value, async () => true);
  return { ...memory, values, store, count };
}

function app(
  setup: {
    routeDecision?: Decision;
    signedIn?: boolean;
    gate?: () => Gate;
    manifest?: Manifest;
    off?: () => boolean;
    /** Values are kept in the member's data server; `false`: plugins are switched off besides. */
    inSpaces?: ReturnType<typeof spaceValues>["values"];
    running?: false;
    /** What the plugin does when it runs, with its way to call Core. */
    run?: (call: RunCall) => Promise<unknown>;
  } = {},
) {
  const stored = new Map<string, Readonly<Record<string, object>>>();
  const records = new Map<string, InstallationState>();
  let gated = 0;
  const plugins = createPlugins({
    catalog: {
      list: async () => [
        { package: "0".repeat(64), manifest: setup.manifest ?? HELLO, backend: BACKEND_HASH, ui: UI_HASH },
      ],
    },
    packages: {
      file: async (hash) => (hash === UI_HASH ? UI : hash === BACKEND_HASH ? "export default (i) => i;" : null),
    },
    store: {
      list: async () => heldMap(records),
      get: async (_did, plugin) => heldAs(records.get(plugin)),
      save: async (_did, plugin, state) => (records.set(plugin, state), versionOfSaved(state)),
      remove: async (_did, plugin) => void records.delete(plugin),
    },
    switches: { read: async () => ({ off: setup.off?.() ?? false, change: setup.off?.() ? 1 : 0 }) },
    runner: {
      timeoutMs: 1_000,
      run: async (_plugin, _module, input, call) => ({
        ok: true,
        value: (await setup.run?.(call)) ?? { echoed: input },
      }),
    },
    authorizer: { may: async () => "allow" },
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
    data: memoryData(stored, (_did, plugin) => plugin),
    inSpaces: setup.inSpaces,
  });
  const api = internalApi(
    testDeps({
      sessions: { current: async () => (setup.signedIn === false ? null : { did: ME, expiresAt: new Date() }) },
      authorizer: { may: async () => setup.routeDecision ?? "allow" },
      passkeys: {
        gate: async () => {
          gated += 1;
          return setup.gate?.() ?? null;
        },
      },
      plugins: setup.running === false ? undefined : plugins,
      pluginsWhenOff: { list: async () => ({ offered: [], withdrawn: [] }), switchOff: async () => false },
      ...(setup.inSpaces === undefined ? {} : { spaceValues: setup.inSpaces }),
    }),
  );
  const call = (method: string, path: string, body?: unknown) =>
    api.handle(
      new Request(`http://backend${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }),
    );
  /** Runs hello as its page does: with the name the list gave with its UI. */
  const runOpened = async (input: unknown) =>
    call("POST", "/me/plugins/hello/invoke", { input, opened: (await openedNow(call)) ?? "none" });
  return { call, runOpened, records, stored, gated: () => gated };
}

async function openedNow(call: (method: string, path: string) => Response | Promise<Response>) {
  const { data } = (await (await call("GET", "/me/plugins")).json()) as {
    data?: { installation?: { opened: string } }[];
  };
  return data?.[0]?.installation?.opened;
}

describe("/me/plugins", () => {
  test("install with chosen grants, use it, change and remove it", async () => {
    const { call, runOpened, records } = app();
    expect(await (await call("GET", "/me/plugins")).json()).toEqual({
      data: [
        {
          name: "hello",
          version: "1.0.0",
          title: "Hello",
          description: "Greets you.",
          author: "did:web:unset.sh",
          operations: [{ id: "sh.unset.plugin.profile.read", consent: "Read profiles you can see, your own included" }],
          ui: UI_HASH,
          switchedOff: false,
        },
      ],
      valuesStay: false,
      withdrawn: [],
    });
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(404);
    expect((await runOpened(1)).status).toBe(404);
    expect(
      (await call("PUT", "/me/plugins/hello", { operations: ["sh.unset.plugin.profile.read"], author: AUTHOR })).status,
    ).toBe(204);
    expect(records.get("hello")).toEqual({
      enabled: true,
      operations: ["sh.unset.plugin.profile.read"],
      author: "did:web:unset.sh",
    });
    expect(await (await call("GET", "/me/plugins/hello/ui")).json()).toEqual({ html: UI, hash: UI_HASH });
    expect(await (await runOpened(1)).json()).toEqual({
      ok: true,
      value: { echoed: 1 },
    });
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    expect(records.get("hello")).toEqual({ enabled: true, operations: [], author: "did:web:unset.sh" });
    expect((await call("DELETE", "/me/plugins/hello")).status).toBe(204);
    expect(records.size).toBe(0);
  });

  test("a page runs the installation it was opened with, and no later one of the same name", async () => {
    const { call } = app();
    const install = (operations: readonly string[]) => call("PUT", "/me/plugins/hello", { operations, author: AUTHOR });
    const run = (opened: unknown) => call("POST", "/me/plugins/hello/invoke", { input: 1, opened });
    await install(["sh.unset.plugin.profile.read"]);
    const first = await openedNow(call);
    expect((await run(first)).status).toBe(200);
    await call("DELETE", "/me/plugins/hello");
    expect((await run(first)).status).toBe(404);
    await install([]);
    const refused = await run(first);
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([409, "installation_changed"]);
    expect((await run(await openedNow(call))).status).toBe(200);
    // One that names nothing is refused before anything runs.
    expect((await run(undefined)).status).toBe(422);
  });

  test("refusals: unknown plugin, operation not asked for, no session, not allowed", async () => {
    expect((await app().call("PUT", "/me/plugins/nope", { operations: [], author: AUTHOR })).status).toBe(404);
    const notAsked = await app().call("PUT", "/me/plugins/hello", { operations: ["account.delete@1"], author: AUTHOR });
    expect(notAsked.status).toBe(400);
    expect(await notAsked.json()).toMatchObject({ code: "not_requested" });
    expect((await app({ signedIn: false }).call("GET", "/me/plugins")).status).toBe(401);
    expect(
      (await app({ routeDecision: "deny" }).call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR }))
        .status,
    ).toBe(403);
    expect((await app({ routeDecision: "unavailable" }).call("GET", "/me/plugins")).status).toBe(503);
    expect((await app().call("PUT", "/me/plugins/Bad!", { operations: [], author: AUTHOR })).status).toBe(422);
  });

  test("installing or granting more needs a fresh confirmation, revoking does not", async () => {
    const READ = "sh.unset.plugin.profile.read";
    let answer: Gate = "passkey_required";
    const { call, records, gated } = app({ gate: () => answer });
    const refused = await call("PUT", "/me/plugins/hello", { operations: [READ], author: AUTHOR });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "passkey_required" });
    expect(records.size).toBe(0);
    answer = "sign_in_again";
    expect(await (await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).json()).toMatchObject({
      code: "sign_in_again",
    });
    answer = "no_session";
    expect((await call("PUT", "/me/plugins/hello", { operations: [READ], author: AUTHOR })).status).toBe(401);
    answer = null;
    expect((await call("PUT", "/me/plugins/hello", { operations: [READ], author: AUTHOR })).status).toBe(204);
    answer = "passkey_required";
    const before = gated();
    expect((await call("PUT", "/me/plugins/hello", { operations: [READ], author: AUTHOR })).status).toBe(204);
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    expect(gated()).toBe(before);
    expect(records.get("hello")).toEqual({ enabled: true, operations: [], author: "did:web:unset.sh" });
    expect((await call("PUT", "/me/plugins/hello", { operations: [READ], author: AUTHOR })).status).toBe(403);
    expect(records.get("hello")).toEqual({ enabled: true, operations: [], author: "did:web:unset.sh" });
  });

  test("an author change: refused without a fresh confirmation or for another author, the record kept", async () => {
    let answer: Gate = "passkey_required";
    const { call, records } = app({ gate: () => answer });
    const changed = { enabled: true, operations: [], author: "did:web:someone-else.example" } as const;
    records.set("hello", changed);
    const refused = await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "passkey_required" });
    expect(records.get("hello")).toEqual(changed);
    answer = null;
    const other = await call("PUT", "/me/plugins/hello", { operations: [], author: changed.author });
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ code: "author_changed" });
    expect(records.get("hello")).toEqual(changed);
  });

  test("a record that names no author is off, and needs a fresh confirmation to be on again", async () => {
    const { call, records, gated } = app({ gate: () => "passkey_required" });
    records.set("hello", { enabled: true, operations: ["sh.unset.plugin.profile.read"] });
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(404);
    const before = gated();
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(403);
    expect(gated()).toBe(before + 1);
    expect(records.get("hello")).toEqual({ enabled: true, operations: ["sh.unset.plugin.profile.read"] });
  });

  test("a plugin whose author changed is off until the member confirms it again", async () => {
    const { call, records, gated } = app({ gate: () => null });
    records.set("hello", { enabled: true, operations: [], author: "did:web:someone-else.example" });
    const listed = (await (await call("GET", "/me/plugins")).json()) as { data: { installation: unknown }[] };
    expect(listed.data[0]?.installation).toEqual({
      enabled: true,
      operations: [],
      authorChanged: true,
      opened: expect.any(String) as string,
      askAgain: false,
    });
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(404);
    const before = gated();
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    expect(gated()).toBe(before + 1);
    expect(records.get("hello")?.author).toBe("did:web:unset.sh");
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(200);
  });

  test("a plugin switched off for everyone is listed as off, runs for nobody and is not added, and can be removed", async () => {
    let off = false;
    const { call, runOpened, records } = app({ off: () => off });
    const READ = "sh.unset.plugin.profile.read";
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    off = true;
    expect(await (await call("GET", "/me/plugins")).json()).toMatchObject({ data: [{ switchedOff: true }] });
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(404);
    expect((await call("GET", "/me/plugins/hello/settings")).status).toBe(404);
    expect((await runOpened(1)).status).toBe(404);
    const more = await call("PUT", "/me/plugins/hello", { operations: [READ], author: AUTHOR });
    expect([more.status, await more.json()]).toMatchObject([409, { code: "switched_off" }]);
    expect((await call("DELETE", "/me/plugins/hello")).status).toBe(204);
    expect(records.size).toBe(0);
  });

  test.each([
    ["by another author", { author: "did:web:other.example" }],
    ["whose consent lapsed", { author: AUTHOR, askAgain: true }],
  ] as const)(
    "one installed %s is not even narrowed while it is switched off, and can be removed",
    async (_what, state) => {
      let off = true;
      const { call, records } = app({ off: () => off });
      const held = { enabled: true, operations: ["sh.unset.plugin.profile.read"], ...state } as const;
      records.set("hello", held);
      const narrow = () => call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR });
      const refused = await narrow();
      expect([refused.status, await refused.json()]).toMatchObject([409, { code: "switched_off" }]);
      expect(records.get("hello")).toMatchObject(held);
      off = false;
      expect((await narrow()).status).toBe(204);
      off = true;
      expect((await call("DELETE", "/me/plugins/hello")).status).toBe(204);
      expect(records.size).toBe(0);
    },
  );

  test("an installed plugin's options: read with defaults, set, refused when a value does not fit", async () => {
    const settings = [
      { key: "digest", label: "Daily digest", kind: "toggle" },
      { key: "tone", label: "Tone", kind: "choice", choices: ["Warm", "Plain"] },
    ] as const;
    const { call, stored } = app({ manifest: { ...HELLO, settings } });
    expect((await call("GET", "/me/plugins/hello/settings")).status).toBe(404);
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    const form = (await (await call("GET", "/me/plugins/hello/settings")).json()) as { version: string };
    expect(form).toEqual({ settings, values: { digest: false, tone: "Warm" }, version: form.version } as never);
    const { version } = form;
    const refused = await call("PUT", "/me/plugins/hello/settings", { version, values: { tone: "Loud" } });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: "setting_invalid" });
    expect((await call("PUT", "/me/plugins/hello/settings", { version, values: { digest: true } })).status).toBe(204);
    expect(stored.get("hello")).toEqual({ $settings: { digest: true, tone: "Warm" } });
    expect((await call("PUT", "/me/plugins/other/settings", { version, values: {} })).status).toBe(404);
  });

  test("options are saved only to the installation whose form was opened", async () => {
    const settings = [{ key: "digest", label: "Daily digest", kind: "toggle" }] as const;
    const { call, records, stored } = app({ manifest: { ...HELLO, settings } });
    const add = () => call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR });
    const opened = async () =>
      ((await (await call("GET", "/me/plugins/hello/settings")).json()) as { version: string }).version;
    const save = async (version: string) => {
      const response = await call("PUT", "/me/plugins/hello/settings", { version, values: { digest: true } });
      return response.status === 204
        ? "saved"
        : `${response.status} ${((await response.json()) as { code: string }).code}`;
    };
    await add();
    const first = await opened();
    // Another author's plugin of the same name, accepted in another tab.
    records.set("hello", { enabled: true, operations: [], author: "did:web:someone-else.example" });
    await add();
    expect(await save(first)).toBe("409 installation_changed");
    expect(stored.get("hello")).toBeUndefined();
    const second = await opened();
    expect(await save(second)).toBe("saved");
    // Removed and added again: the same plugin, another installation.
    await call("DELETE", "/me/plugins/hello");
    await add();
    expect(await save(second)).toBe("409 installation_changed");
    expect((await call("PUT", "/me/plugins/hello/settings", { values: { digest: true } })).status).toBe(422);
  });

  test("a plugin with no options answers an empty form, and setting one is not_found", async () => {
    const { call } = app();
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    expect(await (await call("GET", "/me/plugins/hello/settings")).json()).toMatchObject({ settings: [], values: {} });
    expect((await call("PUT", "/me/plugins/hello/settings", { version: "1", values: {} })).status).toBe(404);
  });
});

describe("what a plugin stored in the member's own data server", () => {
  const OTHER = "did:web:other.example";
  const [MINE, THEIRS] = [`hello:${AUTHOR}`, `hello:${OTHER}`];
  const install = { operations: ["sh.unset.plugin.profile.read"], author: AUTHOR };
  const setUp = async () => {
    const spaces = spaceValues();
    await spaces.store(AUTHOR, { n: 1 });
    await spaces.store(OTHER, { n: 2 });
    return spaces;
  };
  const keysIn = async (answer: Response) =>
    ((await answer.json()) as { data: { key: string }[] }).data.map((d) => d.key);

  test("stays when the plugin is removed, and is given to it again only when the member says so", async () => {
    const { values } = await setUp();
    const { call, records } = app({ inSpaces: values });
    const asked = await call("PUT", "/me/plugins/hello", install);
    expect([asked.status, ((await asked.json()) as { code: string }).code]).toEqual([409, "values_kept"]);
    expect(records.size).toBe(0);
    expect((await call("PUT", "/me/plugins/hello", { ...install, kept: "use" })).status).toBe(204);
    expect((await call("DELETE", "/me/plugins/hello")).status).toBe(204);
    expect(records.size).toBe(0);
    expect(await keysIn(await call("GET", "/me/plugin-data"))).toEqual([THEIRS, MINE]);
    expect((await call("PUT", "/me/plugins/hello", { ...install, kept: "delete" })).status).toBe(204);
    // Another author's plugin of the same name is not touched.
    expect(await keysIn(await call("GET", "/me/plugin-data"))).toEqual([THEIRS]);
    // Its own permissions are changed without being asked again.
    await values.store.write(ME, { author: AUTHOR, name: "hello" }, "k", { n: 3 }, async () => true);
    expect((await call("PUT", "/me/plugins/hello", { ...install, operations: [] })).status).toBe(204);
  });

  test("is asked about too when a plugin whose removal did not finish is added again", async () => {
    const { values } = await setUp();
    const { call, records } = app({ inSpaces: values });
    records.set("hello", { enabled: false, operations: [], author: AUTHOR });
    const codeOf = async (more: object) => {
      const answer = await call("PUT", "/me/plugins/hello", { ...install, ...more });
      return answer.status === 204 ? 204 : ((await answer.json()) as { code: string }).code;
    };
    expect(await codeOf({ kept: "delete" })).toBe("removal_unfinished");
    expect(await codeOf({ again: true })).toBe("values_kept");
    expect(records.get("hello")?.enabled).toBe(false);
    expect(await keysIn(await call("GET", "/me/plugin-data"))).toEqual([THEIRS, MINE]);
    expect(await codeOf({ again: true, kept: "use" })).toBe(204);
    expect(records.get("hello")?.enabled).toBe(true);
    expect(await keysIn(await call("GET", "/me/plugin-data"))).toEqual([THEIRS, MINE]);
  });

  test("is listed and deleted with plugins switched off, after a fresh confirmation", async () => {
    const { values } = await setUp();
    let gate: Gate = "passkey_required";
    const { call } = app({ inSpaces: values, running: false, gate: () => gate });
    const path = `/me/plugin-data/${encodeURIComponent(MINE)}`;
    expect((await call("DELETE", path)).status).toBe(403);
    expect(await keysIn(await call("GET", "/me/plugin-data"))).toEqual([THEIRS, MINE]);
    gate = null;
    expect((await call("DELETE", path)).status).toBe(204);
    expect(await keysIn(await call("GET", "/me/plugin-data"))).toEqual([THEIRS]);
    expect((await call("DELETE", `/me/plugin-data/${encodeURIComponent("never:did:web:unset.sh")}`)).status).toBe(404);
  });

  test("is listed in parts, each asked for with what the one before gave, and with no key that is none", async () => {
    const { values, spaces } = await setUp();
    // Emptied ones, which come before by their keys.
    for (let n = 0; n < 120; n += 1) await spaces.open(ME, `hello:did:web:a${n}.example`);
    const { call } = app({ inSpaces: values });
    type Part = { data: { key: string }[]; more: boolean; next?: string };
    const first = (await (await call("GET", "/me/plugin-data")).json()) as Part;
    expect(first).toMatchObject({ data: [], more: true });
    const rest = await call("GET", `/me/plugin-data?after=${encodeURIComponent(first.next ?? "")}`);
    expect(await rest.json()).toMatchObject({ data: [{ key: THEIRS }, { key: MINE }], more: false });
    for (const after of ["", "a b", "a/b", "a".repeat(513)])
      expect((await call("GET", `/me/plugin-data?after=${encodeURIComponent(after)}`)).status).toBe(422);
  });

  describe("a write the plugin was allowed before the member took that back", () => {
    const WRITE = "sh.unset.plugin.storage.write";
    const writer: Manifest = { ...HELLO, operations: [WRITE] };
    const wanted = { operations: [WRITE], author: AUTHOR };
    const removing = async (hold: "count" | "change", kept: "use" | "delete" = "use") => {
      const { values, spaces, held, count, state } = await setUp();
      let told: unknown;
      const { call, runOpened, records } = app({
        inSpaces: values,
        manifest: writer,
        run: async (core) => (told = await core(WRITE, { key: "late", value: { n: 9 } })),
      });
      expect((await call("PUT", "/me/plugins/hello", { ...wanted, kept })).status).toBe(204);
      const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const first = async () => {
        reached.resolve();
        await go.promise;
      };
      if (hold === "count") count.before = first;
      else {
        const { change } = spaces;
        Object.assign(spaces, {
          change: async (...sent: Parameters<typeof change>) => {
            Object.assign(spaces, { change });
            await first();
            return change(...sent);
          },
        });
      }
      const run = runOpened(null);
      await reached.promise;
      return {
        call,
        records,
        state,
        spaces,
        run,
        go: go.resolve,
        told: () => told,
        mine: () => held.get(`${ME}/${MINE}`)?.values,
      };
    };

    test.each(["count", "change"] as const)("does not arrive after it: held at the %s", async (hold) => {
      const { call, run, go, told, mine } = await removing(hold);
      expect((await call("DELETE", "/me/plugins/hello")).status).toBe(204);
      go();
      expect((await run).status).toBe(404);
      expect(told()).toEqual({ ok: false, error: "denied" });
      expect([...(mine() ?? [])]).toEqual([["k.k", { n: 1 }]]);
    });

    test.each(["count", "change"] as const)(
      "does not arrive once storing alone was taken from it: held at the %s",
      async (hold) => {
        const { call, records, run, go, told, mine } = await removing(hold);
        expect((await call("PUT", "/me/plugins/hello", { ...wanted, operations: [] })).status).toBe(204);
        expect(records.get("hello")).toMatchObject({ enabled: true, operations: [] });
        go();
        expect((await run).status).toBe(404);
        expect(told()).toEqual({ ok: false, error: "denied" });
        expect([...(mine() ?? [])]).toEqual([["k.k", { n: 1 }]]);
      },
    );

    test("is ended by asking again when the data server could not be told that storing was taken away", async () => {
      const { call, records, run, go, mine, state } = await removing("change");
      const less = { ...wanted, operations: [] };
      state.away = true;
      expect((await call("PUT", "/me/plugins/hello", less)).status).toBe(503);
      expect(records.get("hello")).toMatchObject({ enabled: true, operations: [] });
      state.away = false;
      expect((await call("PUT", "/me/plugins/hello", less)).status).toBe(204);
      go();
      await run;
      expect([...(mine() ?? [])]).toEqual([["k.k", { n: 1 }]]);
    });

    test("keeps the removal unfinished, and the plugin off, while the data server cannot be told", async () => {
      const { call, records, run, go, mine, state } = await removing("count");
      state.away = true;
      expect((await call("DELETE", "/me/plugins/hello")).status).toBe(503);
      expect(records.get("hello")?.enabled).toBe(false);
      state.away = false;
      expect((await call("DELETE", "/me/plugins/hello")).status).toBe(204);
      go();
      await run;
      expect([...(mine() ?? [])]).toEqual([["k.k", { n: 1 }]]);
    });

    test("is not there unasked when a plugin whose removal did not finish is added again before the write came", async () => {
      const { call, records, run, go, mine, spaces, state } = await removing("change", "delete");
      state.away = true;
      expect((await call("DELETE", "/me/plugins/hello")).status).toBe(503);
      expect((await call("PUT", "/me/plugins/hello", { ...wanted, again: true })).status).toBe(503);
      expect(records.get("hello")?.enabled).toBe(false);
      state.away = false;
      // The write goes on in the middle of adding the plugin: when what is stored is looked at for the second time.
      const { readKeys } = spaces;
      let reads = 0;
      Object.assign(spaces, {
        readKeys: async (...asked: Parameters<typeof readKeys>) => {
          reads += 1;
          if (reads === 2) {
            go();
            await run;
          }
          return readKeys(...asked);
        },
      });
      expect((await call("PUT", "/me/plugins/hello", { ...wanted, again: true })).status).toBe(204);
      expect(reads).toBeGreaterThan(1);
      expect([...(mine() ?? [])]).toEqual([]);
    });
  });

  test("is unavailable, not empty, while the data server is away, and nothing is installed over it", async () => {
    const { values, state } = await setUp();
    const { call, records } = app({ inSpaces: values });
    state.away = true;
    expect((await call("GET", "/me/plugin-data")).status).toBe(503);
    expect((await call("DELETE", `/me/plugin-data/${encodeURIComponent(MINE)}`)).status).toBe(503);
    expect((await call("PUT", "/me/plugins/hello", { ...install, kept: "use" })).status).toBe(503);
    expect(records.size).toBe(0);
  });
});
