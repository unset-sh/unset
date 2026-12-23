// The plugin routes through the internal API, over the real operations (modules/plugins) with in-memory ports: who may
// install and use a plugin, what each refusal answers, and that the record is written before the projection.
import { describe, expect, test } from "bun:test";
import type { Decision } from "../../shared/authz/index.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Manifest } from "@unset-sh/plugin-contract";
import { createPlugins, type InstallationState } from "./broker.ts";
import { heldAs, memoryData } from "./test-ports.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";

/** Core's bookmark operations for a test that calls none of them. */
const noBookmarks = {
  saveBookmark: async () => "invalid" as const,
  listBookmarks: async () => [],
  removeBookmark: async () => "not_found" as const,
  clearBookmarkPlaces: async () => {},
};

const AUTHOR = "did:web:unset.sh";
const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const HELLO: Manifest = {
  $type: "sh.unset.plugin.manifest",
  name: "hello",
  version: "1.0.0",
  author: "did:web:unset.sh",
  core: "^2.0.0",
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

function app(
  setup: {
    routeDecision?: Decision;
    projectionFails?: boolean;
    signedIn?: boolean;
    gate?: () => Gate;
    manifest?: Manifest;
    off?: () => boolean;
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
      list: async () => new Map(records),
      get: async (_did, plugin) => heldAs(records.get(plugin)),
      save: async (_did, plugin, state) => void records.set(plugin, state),
      remove: async (_did, plugin) => void records.delete(plugin),
    },
    switches: { read: async () => ({ off: setup.off?.() ?? false, change: setup.off?.() ? 1 : 0 }) },
    projection: {
      project: async () => {
        if (setup.projectionFails) throw new Error("down");
      },
    },
    runner: { timeoutMs: 1_000, run: async (_plugin, _module, input) => ({ ok: true, value: { echoed: input } }) },
    authorizer: { may: async () => "allow", ready: async () => true },
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
    data: memoryData(stored, (_did, plugin) => plugin),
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
      plugins,
    }),
  );
  const call = (method: string, path: string, body?: unknown) =>
    api.handle(
      new Request(`http://backend${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }),
    );
  return { call, records, stored, gated: () => gated };
}

describe("/me/plugins", () => {
  test("install with chosen grants, use it, change and remove it", async () => {
    const { call, records } = app();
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
      withdrawn: [],
    });
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(404);
    expect((await call("POST", "/me/plugins/hello/invoke", { input: 1 })).status).toBe(404);
    expect(
      (await call("PUT", "/me/plugins/hello", { operations: ["sh.unset.plugin.profile.read"], author: AUTHOR })).status,
    ).toBe(204);
    expect(records.get("hello")).toEqual({
      enabled: true,
      operations: ["sh.unset.plugin.profile.read"],
      author: "did:web:unset.sh",
    });
    expect(await (await call("GET", "/me/plugins/hello/ui")).json()).toEqual({ html: UI, hash: UI_HASH });
    expect(await (await call("POST", "/me/plugins/hello/invoke", { input: 1 })).json()).toEqual({
      ok: true,
      value: { echoed: 1 },
    });
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    expect(records.get("hello")).toEqual({ enabled: true, operations: [], author: "did:web:unset.sh" });
    expect((await call("DELETE", "/me/plugins/hello")).status).toBe(204);
    expect(records.size).toBe(0);
  });

  test("refusals: unknown plugin, operation not asked for, projection down, no session, not allowed", async () => {
    expect((await app().call("PUT", "/me/plugins/nope", { operations: [], author: AUTHOR })).status).toBe(404);
    const notAsked = await app().call("PUT", "/me/plugins/hello", { operations: ["account.delete@1"], author: AUTHOR });
    expect(notAsked.status).toBe(400);
    expect(await notAsked.json()).toMatchObject({ code: "not_requested" });
    const down = app({ projectionFails: true });
    expect(
      (await down.call("PUT", "/me/plugins/hello", { operations: ["sh.unset.plugin.profile.read"], author: AUTHOR }))
        .status,
    ).toBe(503);
    expect(down.records.has("hello")).toBe(false);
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
    expect(listed.data[0]?.installation).toEqual({ enabled: true, operations: [], authorChanged: true });
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(404);
    const before = gated();
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    expect(gated()).toBe(before + 1);
    expect(records.get("hello")?.author).toBe("did:web:unset.sh");
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(200);
  });

  test("a plugin switched off for everyone is listed as off, runs for nobody and is not added, and can be removed", async () => {
    let off = false;
    const { call, records } = app({ off: () => off });
    const READ = "sh.unset.plugin.profile.read";
    expect((await call("PUT", "/me/plugins/hello", { operations: [], author: AUTHOR })).status).toBe(204);
    off = true;
    expect(await (await call("GET", "/me/plugins")).json()).toMatchObject({ data: [{ switchedOff: true }] });
    expect((await call("GET", "/me/plugins/hello/ui")).status).toBe(404);
    expect((await call("GET", "/me/plugins/hello/settings")).status).toBe(404);
    expect((await call("POST", "/me/plugins/hello/invoke", { input: 1 })).status).toBe(404);
    const more = await call("PUT", "/me/plugins/hello", { operations: [READ], author: AUTHOR });
    expect([more.status, await more.json()]).toMatchObject([409, { code: "switched_off" }]);
    expect((await call("DELETE", "/me/plugins/hello")).status).toBe(204);
    expect(records.size).toBe(0);
  });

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
