// A whole visit through the tester's MCP tools against a small local site, as a Grok Bot would make it.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium } from "@playwright/test";
import { MAX_THOUGHTS, createTester } from "./mcp.ts";
import { loadMemory } from "./memory.ts";
import type { Persona } from "./persona.ts";
import { CAST } from "./personas/index.ts";
import { maya } from "./personas/maya.ts";
import { loadSecrets, saveSecrets } from "./vault.ts";

setDefaultTimeout(60_000);
const TOKEN = "t".repeat(40);
let browser: Browser;
const pages: Record<string, string> = {
  "/home": `<title>Home</title><main><h1>Home</h1><img src="https://example.com/tracker.png" alt="">
    <button onclick="this.textContent='Following'; console.error('follow failed quietly')">Follow Theo</button>
    <button onclick="window.open('/setup', '_blank', 'noopener')">Set up Messages</button></main>`,
  "/setup": `<title>Setup</title><main><h1>Save your recovery key</h1><p aria-hidden="true">EsTc abcd 1234 WXYZ 9f9f</p>
    <input aria-label="Recovery key" readonly value="EsTc abcd 1234 WXYZ 9f9f"></main>`,
};
const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) => {
    const html = pages[new URL(request.url).pathname];
    return html === undefined
      ? new Response("missing", { status: 404 })
      : new Response(html, { headers: { "content-type": "text/html" } });
  },
});
const web = new URL(`http://127.0.0.1:${site.port}`);

beforeAll(async () => {
  const executablePath = process.env["CHROMIUM_PATH"];
  browser = await chromium.launch(executablePath === undefined ? {} : { executablePath });
});
afterAll(async () => {
  await browser.close();
  await site.stop();
});

type Answer = { status: number; text: string; isError: boolean; images: number };

function testerFor(
  dir: string,
  persona: Persona,
  events: string[],
  origin = web,
  chat = new URL("https://staging.unset.cc"),
) {
  const tester = createTester({
    browser,
    origins: { web: origin, pds: new URL("https://staging.unset.ac"), chat },
    allowed: ["127.0.0.1"],
    stateDir: dir,
    now: () => new Date(),
    log: (event) => events.push(event),
    persona,
    cast: CAST,
    token: TOKEN,
    random: () => 0.5,
    events: (event) => events.push(event),
  });
  const call = async (name: string, args: unknown = {}, token = TOKEN): Promise<Answer> => {
    const response = await tester.fetch(
      new Request("http://tester/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }),
    );
    const body = await response.text();
    const data = /^data: (.*)$/m.exec(body)?.[1];
    const result =
      data === undefined
        ? {}
        : (JSON.parse(data) as { result?: { content?: { type: string; text?: string }[]; isError?: boolean } }).result;
    const content = result?.content ?? [];
    return {
      status: response.status,
      text: content.find((part) => part.type === "text")?.text ?? "",
      isError: result?.isError === true,
      images: content.filter((part) => part.type === "image").length,
    };
  };
  return call;
}

test("a Grok Bot visits on Maya's phone: follows, notes a bug, leaves and writes a diary", async () => {
  const dir = await mkdtemp(join(tmpdir(), "personas-"));
  await saveSecrets(dir, "maya", { handle: "maya-okafor.staging.unset.ac", password: "never-shown" });
  const events: string[] = [];
  const call = testerFor(dir, maya, events);
  const seen: string[] = [];
  const said = async (name: string, args?: unknown) => {
    const answer = await call(name, args);
    seen.push(answer.text);
    return answer;
  };

  expect((await call("about_me", {}, "wrong-token-of-enough-length-000000")).status).toBe(401);
  expect(events).toContain("mcp.refused");
  expect((await said("about_me")).text).toContain("You are Maya Okafor");
  expect((await said("look")).isError).toBe(true);

  const started = await said("start_visit", { device: "phone" });
  expect(started.text).toContain("You picked up your Android phone");
  expect(started.text).toContain("Right now you feel");
  expect((await said("share_thought", { kind: "question", text: "Can I pin a card to the top?" })).text).toBe(
    "Written down.",
  );
  expect(started.text).toContain('button "Follow Theo"');
  const clicked = await said("click", { role: "button", name: "Follow Theo" });
  expect(clicked.text.startsWith("ok")).toBe(true);
  expect(clicked.text).toContain('button "Following"');
  expect((await said("click", { role: "nonsense", name: "x" })).isError).toBe(true);
  expect(
    (await said("note_bug", { title: "No confirmation", what_happened: "Nothing said so", expected: "A message" }))
      .text,
  ).toBe("Noted.");
  expect((await said("see_screen")).images).toBe(1);
  const setup = await said("click", { role: "button", name: "Set up Messages" });
  const keyScreen = await said("see_screen");
  expect(keyScreen.images).toBe(0);
  expect(keyScreen.text).toContain("no picture");
  expect(setup.text).toContain('heading "Save your recovery key"');
  expect((await said("note_bug", { title: "Key screen", what_happened: "Shown", expected: "Fine" })).text).toBe(
    "Noted.",
  );
  expect(
    (
      await said("end_visit", {
        reason: "done for today",
        diary: "Followed Theo. Wasn't sure it worked.",
        people: [{ name: "Kenji Sato", feeling: "haven't found him yet" }],
        goals: ["find Kenji"],
      })
    ).text,
  ).toContain("Closed");

  const memory = await loadMemory(dir, maya, CAST);
  expect(memory.diary.at(-1)?.text).toBe("Followed Theo. Wasn't sure it worked.");
  expect(memory.goals).toEqual(["find Kenji"]);
  expect(memory.questions).toEqual(["Can I pin a card to the top?"]);
  expect(memory.seen).toContain("/home");
  expect(events).toContain("visit.blocked_host");
  expect(events).toContain("visit.done");
  expect(seen.join("\n")).not.toContain("never-shown");
  const day = new Date().toISOString().slice(0, 10);
  const bugs = (await readFile(join(dir, "bugs", `${day}.jsonl`), "utf8")).trim().split("\n");
  const reports = bugs.map((line) => JSON.parse(line) as { source: string; title: string; screenshot: string | null });
  expect(reports.map((report) => report.source).sort()).toEqual(["page", "persona", "persona"]);
  expect(reports.find((report) => report.title === "Key screen")?.screenshot).toBeNull();
  expect(reports.find((report) => report.title === "No confirmation")?.screenshot).not.toBeNull();
  const kept = await loadSecrets(dir, "maya");
  expect(kept?.passkeys).toEqual({ phone: [] });
  // That key was shown on a page of unset, not on the Messages site.
  expect(kept?.recoveryKey).toBeUndefined();
  expect(await Bun.file(join(dir, "browser", "maya-phone.json")).exists()).toBe(true);
});

test("a new recovery key is saved when the Messages site shows it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "personas-"));
  await saveSecrets(dir, "maya", { handle: "maya-okafor.staging.unset.ac", password: "never-shown" });
  const call = testerFor(dir, maya, [], web, web);
  await call("start_visit", { device: "computer" });
  await call("click", { role: "button", name: "Set up Messages" });
  await call("end_visit", { reason: "done", diary: "Saved my key.", people: [], goals: [] });
  expect((await loadSecrets(dir, "maya"))?.recoveryKey).toBe("EsTc abcd 1234 WXYZ 9f9f");
});

test("a visit closed by its step limit still takes the diary once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "personas-"));
  await saveSecrets(dir, "maya", { handle: "maya-okafor.staging.unset.ac", password: "never-shown" });
  const call = testerFor(dir, { ...maya, maxSteps: 1 }, []);
  const diary = { reason: "done", diary: "Only had a minute.", people: [], goals: [] };

  await call("start_visit", { device: "computer" });
  await call("click", { role: "button", name: "Follow Theo" });
  expect((await call("look")).text).toContain("Call end_visit to write your diary");
  expect((await call("end_visit", diary)).text).toContain("Closed");
  expect((await loadMemory(dir, maya, CAST)).diary.at(-1)?.text).toBe("Only had a minute.");
  expect((await call("end_visit", diary)).isError).toBe(true);
});

test("thoughts are capped per visit and the cap resets with the next visit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "personas-"));
  await saveSecrets(dir, "maya", { handle: "maya-okafor.staging.unset.ac", password: "never-shown" });
  const call = testerFor(dir, maya, []);
  const thought = { kind: "idea", text: "Cards could have colours." };

  for (let i = 0; i < MAX_THOUGHTS; i++) expect((await call("share_thought", thought)).text).toBe("Written down.");
  expect((await call("share_thought", thought)).isError).toBe(true);
  await call("start_visit", { device: "computer" });
  expect((await call("share_thought", thought)).text).toBe("Written down.");
});

test("a visit that cannot reach unset leaves no browser open", async () => {
  const dir = await mkdtemp(join(tmpdir(), "personas-"));
  await saveSecrets(dir, "maya", { handle: "maya-okafor.staging.unset.ac", password: "never-shown" });
  const before = browser.contexts().length;
  const call = testerFor(dir, maya, [], new URL("http://127.0.0.1:9"));

  expect((await call("start_visit", { device: "phone" })).isError).toBe(true);
  expect(browser.contexts().length).toBe(before);
});
