import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { filesOf, OPENFGA_DEFAULT_URL, SERVICES, type Service } from "./test-services.ts";

const root = join(import.meta.dir, "..");
const strict = process.argv.includes("--strict");

type Outcome = { name: string; status: "passed" | "failed" | "not run"; detail: string };
const outcomes: Outcome[] = [];

const openFgaReachable = async (): Promise<boolean> => {
  const url = process.env.FGA_URL ?? OPENFGA_DEFAULT_URL;
  try {
    return (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2_000) })).ok;
  } catch {
    return false;
  }
};

const availability = async (): Promise<Record<Service, string | null>> => {
  const missing = (service: Service): string | null => {
    const unset = SERVICES[service].env.filter((name) => !process.env[name]);
    return unset.length === 0 ? null : `${unset.join(", ")} not set`;
  };
  return {
    postgres: missing("postgres"),
    valkey: missing("valkey"),
    synapse: missing("synapse"),
    docker: missing("docker"),
    openfga: (await openFgaReachable()) ? null : `no OpenFGA answered at ${process.env.FGA_URL ?? OPENFGA_DEFAULT_URL}`,
  };
};

const run = async (name: string, command: string[], cwd = root): Promise<void> => {
  process.stdout.write(`\n=== ${name}\n$ ${command.join(" ")}\n`);
  const child = Bun.spawn(command, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  const code = await child.exited;
  outcomes.push({ name, status: code === 0 ? "passed" : "failed", detail: code === 0 ? "" : `exit ${code}` });
};

const skip = (name: string, detail: string): void => {
  process.stdout.write(`\n=== ${name}\nNOT RUN: ${detail}\n`);
  outcomes.push({ name, status: "not run", detail });
};

const findFiles = (dir: string, wanted: (name: string) => boolean): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "service"
        ? []
        : findFiles(path, wanted);
    return wanted(entry.name) ? [path] : [];
  });

const bunfigIgnores = (): string[] => {
  const config = Bun.TOML.parse(readFileSync(join(root, "bunfig.toml"), "utf8")) as {
    test: { pathIgnorePatterns: string[] };
  };
  return config.test.pathIgnorePatterns;
};

const unavailable = Object.entries(await availability()).filter(([, reason]) => reason !== null) as [Service, string][];
const unavailableServices = unavailable.map(([service]) => service);

const ignoreFlags = [...bunfigIgnores(), ...filesOf(unavailableServices)].flatMap((pattern) => [
  "--path-ignore-patterns",
  pattern,
]);
await run("generate", ["bun", "run", "generate"]);
await run("bun test (every workspace and the root scripts)", ["bun", "test", ...ignoreFlags]);

await run("web build", ["bun", "run", "--filter", "@unset-sh/web", "build"]);
await run("web (Vitest)", ["bun", "run", "--filter", "@unset-sh/web", "test:prepared"]);
const webIgnoreFlags = filesOf(unavailableServices)
  .filter((pattern) => pattern.startsWith("apps/web/"))
  .flatMap((pattern) => ["--path-ignore-patterns", pattern.slice("apps/web/".length)]);
await run("web (bun test)", ["bun", "run", "--filter", "@unset-sh/web", "test:bun:prepared", ...webIgnoreFlags]);

const pythonTests = findFiles(".agents/tools", (name) => /(^test_.*|.*_test)\.py$/.test(name));
for (const file of pythonTests) await run(`agent tool: ${file}`, ["python3", file]);

const nodeTests = findFiles(".agents/tools", (name) => name.endsWith(".test.mjs"));
const nodeRuntime = join(root, ".agents/tools/.runtime/node");
for (const file of nodeTests) {
  if (existsSync(join(nodeRuntime, "node_modules"))) {
    await run(`agent tool: ${file}`, ["node", "--test", file]);
  } else {
    skip(
      `agent tool: ${file}`,
      `needs the pinned Node runtime in ${relative(root, nodeRuntime)} (see .agents/tools/README.md)`,
    );
  }
}

for (const [service, reason] of unavailable) {
  skip(
    `${service} suites`,
    `${reason}; start with \`${SERVICES[service].start}\` and see docs/testing.md for the variables`,
  );
}

process.stdout.write("\n=== Summary\n");
for (const { name, status, detail } of outcomes) {
  process.stdout.write(`${status.toUpperCase().padEnd(8)} ${name}${detail ? ` (${detail})` : ""}\n`);
}
const failed = outcomes.some((outcome) => outcome.status === "failed");
const notRun = outcomes.some((outcome) => outcome.status === "not run");
if (notRun) process.stdout.write("Some suites did not run; this is not a full pass.\n");
process.exit(failed || (strict && notRun) ? 1 : 0);
