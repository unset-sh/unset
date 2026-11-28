import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { InMemoryTransport } from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js";
import { ListResourcesResultSchema } from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/types.js";
import {
  DEDICATED_IDENTITY,
  READ_TOOLS,
  UNTRUSTED_CONTENT_BANNER,
  createReadOnlyServer,
  requireDedicatedIdentity,
  restrictedFetch,
  selectTools,
  sshChildEnvironment,
} from "./project-mcp.mjs";

const inventory = () =>
  READ_TOOLS.map((name) => ({
    name,
    description: "Read fixture metadata",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  }));

test("only explicit reviewed names are selected; annotation drift fails closed", () => {
  const tools = inventory();
  tools.push({ ...tools[0], name: "createTextPrompt", annotations: { readOnlyHint: false } });
  tools.push({ ...tools[0], name: "newUpstreamRead" });
  assert.deepEqual(
    selectTools(tools).map((tool) => tool.name),
    READ_TOOLS,
  );
  tools[0].annotations.readOnlyHint = false;
  assert.throws(() => selectTools(tools));
  assert.throws(() => selectTools(inventory().slice(1)));
});

test("stdio-facing server denies writes, unknown tools, tasks and resources; redacts upstream failures", async () => {
  const calls = [];
  let result = { content: [{ type: "text", text: '{"data":[]}' }] };
  const upstream = {
    callTool: async (request) => {
      calls.push(request);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  const secret = "synthetic-secret-never-display";
  const server = createReadOnlyServer(upstream, selectTools(inventory()), [secret]);
  const client = new Client({ name: "fixture", version: "1" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    assert.deepEqual(Object.keys(client.getServerCapabilities()), ["tools"]);
    assert.equal((await client.listTools()).tools.length, READ_TOOLS.length);
    for (const name of ["createTextPrompt", "deleteDatasetItem", "newUpstreamRead", "__proto__"]) {
      assert.equal((await client.callTool({ name, arguments: {} })).isError, true);
    }
    await assert.rejects(client.request({ method: "resources/list" }, ListResourcesResultSchema));
    assert.equal(calls.length, 0);
    const listed = await client.callTool({ name: "listPrompts", arguments: { limit: 1 } });
    assert.equal(listed.isError, undefined);
    assert.equal(listed.content[0].text, UNTRUSTED_CONTENT_BANNER + '{"data":[]}');
    assert.equal(calls.length, 1);
    for (const sensitive of [
      new Error(secret),
      { isError: true, content: [{ type: "text", text: secret }] },
      { content: [{ type: "text", text: secret }] },
      { content: [{ type: "resource_link", uri: "https://untrusted.invalid/", name: "unexpected" }] },
    ]) {
      result = sensitive;
      const reply = await client.callTool({ name: "listPrompts", arguments: {} });
      assert.equal(reply.isError, true);
      assert.equal(JSON.stringify(reply).includes(secret), false);
    }
  } finally {
    await client.close();
    await server.close();
  }
});

test("SSH child environment keeps the dedicated identity and omits the agent socket", () => {
  const previous = process.env.SSH_AUTH_SOCK;
  process.env.SSH_AUTH_SOCK = "/tmp/unset-agent.sock";
  try {
    const environment = sshChildEnvironment("/tmp/unset-home");
    assert.equal(DEDICATED_IDENTITY, "~/.ssh/unset-langfuse");
    requireDedicatedIdentity(DEDICATED_IDENTITY);
    assert.throws(() => requireDedicatedIdentity("~/.ssh/id_ed25519"));
    assert.deepEqual(environment, { PATH: "/usr/bin:/bin", HOME: "/tmp/unset-home" });
    assert.equal(Object.hasOwn(environment, "SSH_AUTH_SOCK"), false);
  } finally {
    if (previous === undefined) delete process.env.SSH_AUTH_SOCK;
    else process.env.SSH_AUTH_SOCK = previous;
  }
});

test("HTTP adapter sends credentials only through the private socket to the exact MCP path; rejects redirects and writes", async () => {
  const directory = await mkdtemp("/tmp/unset-lf-test-");
  const socketPath = join(directory, "fixture.sock");
  const seen = [];
  let status = 200;
  let body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
  const server = http.createServer((request, response) => {
    seen.push({ url: request.url, auth: request.headers.authorization, host: request.headers.host });
    request.resume();
    response.writeHead(status, {
      "content-type": "application/json",
      ...(status === 302 ? { location: "http://untrusted.invalid/steal" } : {}),
    });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  const endpoint = "http://127.0.0.1:13000/api/public/mcp";
  const token = "Basic synthetic-only";
  let alive = true;
  const fetch = restrictedFetch({ socketPath, endpoint, authorization: token, secrets: [token], isAlive: () => alive });
  const request = { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) };
  try {
    assert.equal((await fetch(endpoint, request)).status, 200);
    assert.deepEqual(seen[0], { url: "/api/public/mcp", auth: token, host: "127.0.0.1:13000" });
    assert.equal((await fetch(endpoint, { method: "GET" })).status, 405);
    for (const target of [
      "http://evil.invalid/api/public/mcp",
      endpoint + "?redirect=1",
      "http://127.0.0.1:13000/other",
    ]) {
      await assert.rejects(fetch(target, request));
    }
    await assert.rejects(fetch(endpoint, { method: "DELETE" }));
    await assert.rejects(
      fetch(endpoint, {
        method: "POST",
        body: JSON.stringify({ method: "tools/call", params: { name: "createTextPrompt" } }),
      }),
    );
    assert.equal(seen.length, 1);
    status = 302;
    await assert.rejects(fetch(endpoint, request));
    assert.equal(seen.length, 2);
    status = 200;
    body = JSON.stringify({ leaked: token });
    await assert.rejects(fetch(endpoint, request), (error) => !error.message.includes(token));
    alive = false;
    await assert.rejects(fetch(endpoint, request));
    assert.equal(seen.length, 3);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
