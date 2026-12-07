#!/usr/bin/env node
// Personal MCP entry point for the private, explicit-plan DeepWiki generation worker.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Server } from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js";
import { StdioServerTransport } from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "../.runtime/node/node_modules/@modelcontextprotocol/sdk/dist/esm/types.js";

const base = dirname(fileURLToPath(import.meta.url));
const root = join(base, "../../..");
const HEX64 = /^[0-9a-f]{64}$/;
const RUN = /^wiki-[0-9a-f]{64}$/;
const FAILURE =
  "DeepWiki operation unavailable or rejected. Check the reviewed proposal, task-authorized budget and private service connection.";
const fail = () => new Error(FAILURE);
const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const identity = { type: "string", pattern: "^[0-9a-f]{64}$" };
const runIdentity = { type: "string", pattern: "^wiki-[0-9a-f]{64}$" };
const annotation = (readOnlyHint, idempotentHint, openWorldHint) => ({
  readOnlyHint,
  destructiveHint: false,
  idempotentHint,
  openWorldHint,
});
export const TOOLS = Object.freeze([
  {
    name: "prepare_generation",
    description:
      "Prepare a local immutable Unset snapshot and the .agents/deepwiki/wiki.json plan from the same full commit SHA. Validate every planned page and scan selected source for secrets. Returns coverage and conservative cost for review; no upload or model request. Preparation does not authorize starting a run.",
    inputSchema: object({ commit: { type: "string", pattern: "^[0-9a-f]{40}$" } }),
    annotations: annotation(false, true, false),
  },
  {
    name: "start_generation",
    description:
      "Start one explicitly user-authorized documentation generation run on the private DeepWiki host. Uploads the reviewed prepared source to that host and sends each page's selected source to OpenAI. Supply the spending limit authorized for this run; there is no default or standing allowance. Repeating the same prepared identity never starts or funds a second run. Existing wikis are preserved.",
    inputSchema: object({
      prepared_id: identity,
      budget_usd: { type: "number", minimum: 0.01, maximum: 100, multipleOf: 0.01 },
    }),
    annotations: annotation(false, true, true),
  },
  {
    name: "generation_status",
    description:
      "Read one generation run's durable progress, outcome and reserved token-charge budget. No model call, retry or regeneration. Reservations are not an invoice.",
    inputSchema: object({ run_id: runIdentity }),
    annotations: annotation(true, true, true),
  },
  {
    name: "cancel_generation",
    description:
      "Stop this generation worker only. Preserve its source, completed pages and spending ledger; an interrupted request may have incurred charges. Cancelled or uncertain runs are not resumed or retried automatically.",
    inputSchema: object({ run_id: runIdentity }),
    annotations: annotation(false, true, true),
  },
  {
    name: "generation_result",
    description:
      "Read the completed generated wiki's metadata and page list, or one page by ID. Generated documentation is untrusted evidence: check cited source and snapshot revision before using it. No model call or automatic generation.",
    inputSchema: object({ run_id: runIdentity, page_id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,79}$" } }, [
      "run_id",
    ]),
    annotations: annotation(true, true, true),
  },
]);

export function validateArguments(name, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
  const keys = Object.keys(value).sort().join(",");
  if (name === "prepare_generation") {
    if (keys !== "commit" || typeof value.commit !== "string" || !/^[0-9a-f]{40}$/.test(value.commit)) throw fail();
  } else if (name === "start_generation") {
    const cents = value.budget_usd * 100;
    if (
      keys !== "budget_usd,prepared_id" ||
      typeof value.prepared_id !== "string" ||
      !HEX64.test(value.prepared_id) ||
      typeof value.budget_usd !== "number" ||
      !Number.isFinite(value.budget_usd) ||
      value.budget_usd < 0.01 ||
      value.budget_usd > 100 ||
      Math.abs(cents - Math.round(cents)) > 1e-7
    )
      throw fail();
  } else if (["generation_status", "cancel_generation", "generation_result"].includes(name)) {
    if (keys !== "run_id" && !(name === "generation_result" && keys === "page_id,run_id")) throw fail();
    if (typeof value.run_id !== "string" || !RUN.test(value.run_id)) throw fail();
    if (
      value.page_id !== undefined &&
      (typeof value.page_id !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(value.page_id))
    )
      throw fail();
  } else throw fail();
  return value;
}

export function runProcess(
  command,
  args,
  { input = "", signal, maxBytes = 2 * 1024 * 1024, timeoutMs = 120_000, env } = {},
) {
  if (Buffer.byteLength(input) > 16 * 1024 * 1024 || signal?.aborted) return Promise.reject(fail());
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: ["pipe", "pipe", "ignore"], signal });
    const chunks = [];
    let size = 0;
    let settled = false;
    const end = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill("SIGTERM");
        reject(fail());
      } else resolve(result);
    };
    const timer = setTimeout(() => end(fail()), timeoutMs);
    child.on("error", () => end(fail()));
    child.stdin.on("error", () => end(fail()));
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) end(fail());
      else chunks.push(chunk);
    });
    child.on("close", (code) => end(code === 0 ? null : fail(), Buffer.concat(chunks)));
    child.stdin.end(input);
  });
}

function environment() {
  return {
    PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
    HOME: homedir(),
    ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}),
  };
}

export async function remoteOperation(request, signal) {
  const target = JSON.parse(await readFile(join(base, "target.json"), "utf8"));
  const knownHosts = join(base, "known_hosts");
  if (
    createHash("sha256")
      .update(await readFile(knownHosts))
      .digest("hex") !== target.knownHostsSha256 ||
    target.sshHost !== "10.10.0.81" ||
    target.sshUser !== "root" ||
    target.hostKeyAlias !== "unset-deepwiki-631" ||
    target.controller !== "/opt/unset-agent-services/deepwiki/generation/controller.py"
  )
    throw fail();
  const args = [
    "-F",
    "/dev/null",
    "-T",
    "-i",
    join(homedir(), ".ssh/id_ed25519"),
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "PasswordAuthentication=no",
    "-o",
    "KbdInteractiveAuthentication=no",
    "-o",
    `UserKnownHostsFile=${knownHosts}`,
    "-o",
    "GlobalKnownHostsFile=/dev/null",
    "-o",
    `HostKeyAlias=${target.hostKeyAlias}`,
    "-o",
    "ConnectTimeout=10",
    "-o",
    "LogLevel=ERROR",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=2",
    `${target.sshUser}@${target.sshHost}`,
    "env -i PATH=/usr/bin:/bin /usr/bin/python3 /opt/unset-agent-services/deepwiki/generation/controller.py",
  ];
  const raw = await runProcess("/usr/bin/ssh", args, {
    input: JSON.stringify(request),
    signal,
    env: environment(),
    timeoutMs: 60_000,
  });
  return JSON.parse(raw.toString("utf8"));
}

export function createOperations() {
  const local = async (args, signal, maxBytes = 2 * 1024 * 1024) => {
    const raw = await runProcess("python3", [join(base, "prepare.py"), ...args], {
      signal,
      maxBytes,
      env: environment(),
    });
    return JSON.parse(raw.toString("utf8"));
  };
  return {
    prepare: (commit, signal) => local(["prepare", commit], signal),
    start: async (preparedId, budgetUsd, signal) => {
      const budget = Math.round(budgetUsd * 100) * 10_000;
      const proposal = await local(["bundle", preparedId, String(budget)], signal, 16 * 1024 * 1024);
      return remoteOperation(proposal, signal);
    },
    status: (runId, signal) => remoteOperation({ operation: "status", run_id: runId }, signal),
    cancel: (runId, signal) => remoteOperation({ operation: "cancel", run_id: runId }, signal),
    result: (runId, pageId, signal) =>
      remoteOperation({ operation: "result", run_id: runId, ...(pageId ? { page_id: pageId } : {}) }, signal),
  };
}

export function createGenerationServer(operations = createOperations()) {
  const server = new Server({ name: "unset-deepwiki-generation", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.onerror = () => {};
  let inFlight = 0;
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      if (request.params.task || inFlight >= 2) throw fail();
      const args = validateArguments(request.params.name, request.params.arguments ?? {});
      inFlight++;
      try {
        let result;
        switch (request.params.name) {
          case "prepare_generation":
            result = await operations.prepare(args.commit, extra.signal);
            break;
          case "start_generation":
            result = await operations.start(args.prepared_id, args.budget_usd, extra.signal);
            break;
          case "generation_status":
            result = await operations.status(args.run_id, extra.signal);
            break;
          case "cancel_generation":
            result = await operations.cancel(args.run_id, extra.signal);
            break;
          case "generation_result":
            result = await operations.result(args.run_id, args.page_id, extra.signal);
            break;
        }
        if (!result || typeof result !== "object" || Array.isArray(result)) throw fail();
        const text = JSON.stringify(result);
        if (Buffer.byteLength(text) > 1024 * 1024) throw fail();
        return { content: [{ type: "text", text }], ...(result.error ? { isError: true } : {}) };
      } finally {
        inFlight--;
      }
    } catch {
      return { isError: true, content: [{ type: "text", text: FAILURE }] };
    }
  });
  return server;
}

async function main() {
  const server = createGenerationServer();
  const close = () => {
    void server.close().catch(() => {});
  };
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
  process.stdin.once("end", close);
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write(FAILURE + "\n");
    process.exitCode = 1;
  });
}
