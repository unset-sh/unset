import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { InMemoryTransport } from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js";
import { ListResourcesResultSchema } from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/types.js";
import { createGenerationServer, runProcess, validateArguments } from "./project-mcp.mjs";

const id = "a".repeat(64);
const runId = `wiki-${id}`;
const commit = "b".repeat(40);

test("generation inputs require exact identities and an explicit finite cent-denominated allowance", () => {
  assert.deepEqual(validateArguments("start_generation", { prepared_id: id, budget_usd: 10 }), {
    prepared_id: id,
    budget_usd: 10,
  });
  for (const budget of [undefined, null, "10", 0, -1, NaN, Infinity, 100.01, 0.001]) {
    assert.throws(() => validateArguments("start_generation", { prepared_id: id, budget_usd: budget }));
  }
  for (const value of ["HEAD", "../outside", "$(echo data)", "a".repeat(39), "https://example.invalid"]) {
    assert.throws(() => validateArguments("prepare_generation", { commit: value }));
  }
  for (const args of [
    { run_id: "../outside" },
    { run_id: runId, url: "http://169.254.169.254" },
    { run_id: runId, page_id: "../key" },
  ]) {
    assert.throws(() => validateArguments("generation_result", args));
  }
  assert.throws(() => validateArguments("generate_anything", {}));
  assert.throws(() => validateArguments("start_generation", { prepared_id: id, budget_usd: 10, bypass: true }));
});

test("MCP discovers five accurate operations and invokes only the requested workflow stage", async () => {
  const calls = [];
  const operations = Object.fromEntries(
    ["prepare", "start", "status", "cancel", "result"].map((name) => [
      name,
      async (...args) => {
        calls.push({ name, args });
        return { status: name === "start" ? "started" : "ok", run_id: runId };
      },
    ]),
  );
  const server = createGenerationServer(operations);
  const client = new Client({ name: "synthetic", version: "1" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    assert.deepEqual(Object.keys(client.getServerCapabilities()), ["tools"]);
    const tools = (await client.listTools()).tools;
    assert.equal(tools.length, 5);
    assert.equal(tools.find((t) => t.name === "start_generation").annotations.readOnlyHint, false);
    assert.equal(tools.find((t) => t.name === "cancel_generation").annotations.readOnlyHint, false);
    assert.equal(tools.find((t) => t.name === "generation_status").annotations.readOnlyHint, true);
    assert.equal((await client.callTool({ name: "prepare_generation", arguments: { commit } })).isError, undefined);
    assert.deepEqual(
      calls.map((c) => c.name),
      ["prepare"],
    );
    assert.equal((await client.callTool({ name: "start_generation", arguments: { prepared_id: id } })).isError, true);
    assert.equal(calls.length, 1);
    assert.equal(
      (await client.callTool({ name: "start_generation", arguments: { prepared_id: id, budget_usd: 10 } })).isError,
      undefined,
    );
    assert.deepEqual(calls[1].args.slice(0, 2), [id, 10]);
    for (const name of ["generation_status", "cancel_generation", "generation_result"]) {
      assert.equal((await client.callTool({ name, arguments: { run_id: runId } })).isError, undefined);
    }
    assert.deepEqual(
      calls.map((c) => c.name),
      ["prepare", "start", "status", "cancel", "result"],
    );
    for (const name of ["ask_question", "delete_wiki", "run_shell", "__proto__"]) {
      assert.equal((await client.callTool({ name, arguments: {} })).isError, true);
    }
    await assert.rejects(client.request({ method: "resources/list" }, ListResourcesResultSchema));
    assert.equal(calls.length, 5);
  } finally {
    await client.close();
    await server.close();
  }
});

test("server withholds raw backend exceptions and oversized results", async () => {
  for (const implementation of [
    async () => {
      throw new Error("synthetic-private-value");
    },
    async () => ({ content: "x".repeat(1024 * 1024 + 1) }),
  ]) {
    const server = createGenerationServer({ status: implementation });
    const client = new Client({ name: "fixture", version: "1" }, { capabilities: {} });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
    try {
      const result = await client.callTool({ name: "generation_status", arguments: { run_id: runId } });
      assert.equal(result.isError, true);
      assert.equal(JSON.stringify(result).includes("synthetic-private-value"), false);
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test("child transport bounds output, time, input and cancellation without exposing stderr", async () => {
  const env = { PATH: "/usr/bin:/bin" };
  assert.equal((await runProcess(process.execPath, ["-e", "process.stdout.write('ok')"], { env })).toString(), "ok");
  await assert.rejects(
    runProcess(process.execPath, ["-e", "process.stdout.write('x'.repeat(100))"], { env, maxBytes: 10 }),
  );
  await assert.rejects(runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], { env, timeoutMs: 30 }));
  await assert.rejects(
    runProcess(process.execPath, ["-e", "process.stderr.write('synthetic-private-value');process.exit(1)"], { env }),
    (error) => !error.message.includes("synthetic-private-value"),
  );
  await assert.rejects(runProcess(process.execPath, [], { input: "x".repeat(16 * 1024 * 1024 + 1), env }));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(runProcess(process.execPath, [], { signal: controller.signal, env }));
});
