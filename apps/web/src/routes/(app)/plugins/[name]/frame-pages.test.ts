// The two pages inside a plugin's page: our wrapper and the plugin's own UI page in it. How browsers hold a plugin to
// them is in e2e/built-web/plugin-frame.e2e.ts.
import { expect, test, vi } from "vitest";
import { GET as uiPage } from "./frame/[ui]/+server.ts";
import { GET as wrapper } from "./wrapper/[ui]/+server.ts";

const UI = "a".repeat(64);
const { pluginUi } = vi.hoisted(() => ({ pluginUi: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: { ORIGIN: "https://unset.test" } }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { pluginUi } }) }));

const ask = async (page: typeof wrapper | typeof uiPage, dest: string | null, name = "hello", ui = UI, at?: string) => {
  const url = new URL("https://unset.test/plugins/x");
  if (at !== undefined) url.searchParams.set("at", at);
  return page({
    params: { name, ui },
    url,
    request: new Request(url, { headers: dest === null ? {} : { "sec-fetch-dest": dest } }),
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5_000) },
  } as never);
};

test("only a frame loads them: not a page of its own, a script or a browser that does not say", async () => {
  pluginUi.mockResolvedValue({ ok: true, hash: UI, html: "<p>Hi" });
  for (const page of [wrapper, uiPage]) {
    expect((await ask(page, "iframe")).status).toBe(200);
    for (const dest of ["document", "empty", "object", null])
      await expect(ask(page, dest)).rejects.toMatchObject({ status: 400 });
  }
});

test("a copy of the UI page the browser kept for the frame answers nothing else", async () => {
  pluginUi.mockResolvedValue({ ok: true, hash: UI, html: "<p>Hi" });
  expect((await ask(uiPage, "iframe")).headers.get("vary")).toBe("Sec-Fetch-Dest");
});

test("the wrapper frames that one UI page, sandboxed, and nothing else", async () => {
  const answer = await ask(wrapper, "iframe", "hello", UI, "due?list=7&x=1");
  const policy = String(answer.headers.get("content-security-policy"));
  expect(policy).toContain(`default-src 'none'; frame-src https://unset.test/plugins/hello/frame/${UI}; `);
  expect(policy).not.toContain("unsafe");
  expect(policy).toContain("frame-ancestors 'self'");
  expect(await answer.text()).toContain(
    `<iframe title="Plugin page" sandbox="allow-scripts" src="/plugins/hello/frame/${UI}#due?list=7&amp;x=1"></iframe>`,
  );
});

test("the wrapper takes nothing into its policy or markup but a plugin's name, a hash and a place", async () => {
  for (const [name, ui] of [
    ["hello; script-src *", UI],
    ["hello https:", UI],
    ["hello", `${"a".repeat(63)}"`],
    ["hello", "https:"],
  ])
    await expect(ask(wrapper, "iframe", name, ui)).rejects.toMatchObject({ status: 404 });
  expect(await (await ask(wrapper, "iframe", "hello", UI, '"><script>')).text()).toContain(`/frame/${UI}"></iframe>`);
});
