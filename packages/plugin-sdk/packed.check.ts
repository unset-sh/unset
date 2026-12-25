// The packages as an author gets them: lexicons, plugin-contract and plugin-sdk are packed from dist/, installed in an
// empty project outside the workspace, and Hello is built, checked and tested there. `bun run pack:check` builds dist/
// first and then runs this; it is no `.test.ts`, since the build rewrites generated files other suites read. Installing
// fetches the AT Protocol packages from npm unless Bun's cache has them. Nothing is published.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import ts from "typescript";
import { join, normalize, relative } from "node:path";

const PACKAGES = join(import.meta.dir, "..");
const HELLO = join(PACKAGES, "plugins/hello");
const NAMES = ["lexicons", "plugin-contract", "plugin-sdk"] as const;

/** The workspace's own rules for what an install may bring in (bunfig.toml). */
const INSTALL_RULES = '[install]\nignoreScripts = true\nlinker = "isolated"\nminimumReleaseAge = 259200\n';

let project = "";
/** Another empty project, which installs lexicons alone. */
let reader = "";
const tarballs = new Map<string, string>();

const json = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;

const run = async (cwd: string, ...command: string[]) => {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
};
const ran = async (cwd: string, ...command: string[]) => {
  const result = await run(cwd, ...command);
  if (result.code !== 0) throw new Error(`${command.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
};

beforeAll(async () => {
  project = await mkdtemp(join(tmpdir(), "unset-author-"));
  const packed = join(project, "packed");
  for (const name of NAMES) {
    const before = new Set(await readdir(packed).catch(() => []));
    await ran(join(PACKAGES, name, "dist"), "bun", "pm", "pack", "--ignore-scripts", "--destination", packed);
    const [tarball] = (await readdir(packed)).filter((file) => !before.has(file));
    if (tarball === undefined) throw new Error(`${name} was not packed`);
    tarballs.set(`@unset-sh/${name}`, `file:./packed/${tarball}`);
  }
  const { catalog } = (await json(join(PACKAGES, "../package.json"))).workspaces as { catalog: Record<string, string> };
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({
      name: "an-author",
      private: true,
      type: "module",
      dependencies: { "@unset-sh/plugin-sdk": tarballs.get("@unset-sh/plugin-sdk") },
      devDependencies: {
        "@types/bun": catalog["@types/bun"],
        "@unset-sh/plugin-contract": tarballs.get("@unset-sh/plugin-contract"),
        typescript: catalog.typescript,
      },
      // The siblings are not on a registry yet; each packed version is checked below.
      overrides: Object.fromEntries(tarballs),
    }),
  );
  await writeFile(join(project, "bunfig.toml"), INSTALL_RULES);
  for (const file of ["manifest.json", "backend.js", "backend.test.ts", "ui.html"])
    await cp(join(HELLO, file), join(project, file));
  await ran(project, "bun", "install", "--prefer-offline");

  reader = await mkdtemp(join(tmpdir(), "unset-reader-"));
  const lexicons = tarballs.get("@unset-sh/lexicons")?.replace("file:.", project);
  await writeFile(
    join(reader, "package.json"),
    JSON.stringify({
      name: "a-reader",
      private: true,
      type: "module",
      dependencies: { "@unset-sh/lexicons": `file:${lexicons}` },
      devDependencies: { "@types/bun": catalog["@types/bun"], typescript: catalog.typescript },
    }),
  );
  await writeFile(join(reader, "bunfig.toml"), INSTALL_RULES);
  await ran(reader, "bun", "install", "--prefer-offline");
}, 120_000);

afterAll(() => Promise.all([project, reader].map((folder) => rm(folder, { recursive: true, force: true }))));

const installed = (name: string) => join(project, "node_modules/@unset-sh", name);

/** What an author downloads: the files inside the archive, unpacked by themselves, away from dist/ and the install. */
const unpacked = async (name: string) => {
  const into = join(project, "unpacked", name);
  await mkdir(into, { recursive: true });
  const tarball = tarballs.get(`@unset-sh/${name}`)?.replace("file:", "") ?? "";
  await ran(project, "tar", "-xzf", tarball, "-C", into);
  const root = join(into, "package");
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
  return { root, files, manifest: (await json(join(root, "package.json"))) as Packed };
};
type Packed = {
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly exports: Readonly<Record<string, string | { readonly types: string; readonly default: string }>>;
  readonly bin?: Readonly<Record<string, string>>;
};

test("each archive names its siblings by the version they are packed at, and holds its licence and no source", async () => {
  const versions = new Map<string, unknown>();
  for (const name of NAMES)
    versions.set(`@unset-sh/${name}`, (await json(join(PACKAGES, name, "package.json"))).version);
  for (const name of NAMES) {
    const { manifest, files } = await unpacked(name);
    expect(manifest.version).toBe(versions.get(`@unset-sh/${name}`) as string);
    for (const [dependency, version] of Object.entries(manifest.dependencies ?? {})) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      if (versions.has(dependency)) expect(version).toBe(versions.get(dependency) as string);
    }
    expect(files.filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))).toEqual([]);
    expect(files).toContain("LICENSE");
  }
});

test("each archive holds every file its manifest points at, and declares every package its files import", async () => {
  // The install above overrides the siblings and puts plugin-contract beside plugin-sdk, so it would find either one
  // undeclared.
  for (const name of NAMES) {
    const { root, manifest, files } = await unpacked(name);
    const targets = [
      ...Object.values(manifest.exports).flatMap((target) =>
        typeof target === "string" ? [target] : Object.values(target),
      ),
      ...Object.values(manifest.bin ?? {}),
    ].filter((target) => !target.includes("*"));
    expect(targets.map((target) => normalize(target)).filter((target) => !files.includes(target))).toEqual([]);
    const undeclared = new Set<string>();
    for (const file of files.filter((each) => /\.(js|d\.ts)$/.test(each))) {
      for (const imported of await importsOf(join(root, file))) {
        const owner = imported.split("/", imported.startsWith("@") ? 2 : 1).join("/");
        if (manifest.dependencies?.[owner] === undefined) undeclared.add(`${file}: ${owner}`);
      }
    }
    expect([...undeclared]).toEqual([]);
  }
});

/** The packages a built module or declaration imports, without Node's and Bun's own modules. */
const importsOf = async (path: string) => {
  const { importedFiles } = ts.preProcessFile(await readFile(path, "utf8"), true, true);
  return importedFiles.map((file) => file.fileName).filter((name) => !/^(\.|#|node:|bun$|bun:)/.test(name));
};

test("every export loads, with its declaration beside it", async () => {
  for (const name of ["plugin-sdk", "plugin-contract"]) {
    const { exports } = (await json(join(installed(name), "package.json"))) as {
      exports: Record<string, { types: string; default: string }>;
    };
    for (const [path, target] of Object.entries(exports)) {
      expect(await Bun.file(join(installed(name), target.types)).exists()).toBe(true);
      const specifier = join("@unset-sh", name, path);
      await ran(project, "bun", "-e", `await import(${JSON.stringify(specifier)})`);
    }
  }
});

test("Hello type-checks against the declarations, as a bundler and as Node resolve them", async () => {
  await writeFile(
    join(project, "wrong.ts"),
    `import type { Core } from "@unset-sh/plugin-sdk";
export const use = async (core: Core) => {
  const written = await core.call("sh.unset.plugin.storage.write", { key: "a", value: {} });
  if (written.ok) written.value satisfies object;
  const read = await core.call("sh.unset.plugin.profile.read", {});
  if (read.ok) read.value.did satisfies string;
  // @ts-expect-error -- Core offers no such call
  await core.call("sh.unset.plugin.calendar.read", {});
  // @ts-expect-error -- an event is not called
  await core.call("sh.unset.plugin.event.profileChanged", {});
  // @ts-expect-error -- a notice has a text
  await core.call("sh.unset.plugin.notify", {});
};
`,
  );
  await typeChecks(project);
}, 60_000);

/** Type-checks a folder's files with strict settings, as a bundler and as Node resolve their imports. */
const typeChecks = async (folder: string) => {
  for (const [module, moduleResolution] of [
    ["Preserve", "bundler"],
    ["NodeNext", "nodenext"],
  ] as const) {
    await writeFile(
      join(folder, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module,
          moduleResolution,
          strict: true,
          noEmit: true,
          allowJs: true,
          checkJs: true,
          skipLibCheck: false,
          allowImportingTsExtensions: true,
          types: ["bun"],
        },
        include: ["*.js", "*.ts"],
      }),
    );
    await ran(folder, "bun", "x", "tsc", "-p", ".");
  }
};

test("lexicons installed by itself gives each of its four paths, with their types", async () => {
  const { exports } = (await json(join(reader, "node_modules/@unset-sh/lexicons/package.json"))) as Packed;
  expect(Object.keys(exports).sort()).toEqual([".", "./atproto", "./community", "./crop"]);
  // Types that did not resolve would be `any`, and leave each expected error unused.
  await writeFile(
    join(reader, "reads.ts"),
    `import { fromJson, sh } from "@unset-sh/lexicons";
import { com } from "@unset-sh/lexicons/atproto";
import { community } from "@unset-sh/lexicons/community";
import { ASPECTS, type Crop } from "@unset-sh/lexicons/crop";

// @ts-expect-error -- a display name is text
const wrongName: sh.unset.actor.profile.Main["displayName"] = 1;
// @ts-expect-error -- a record is named by an address
const wrongRef: com.atproto.repo.strongRef.Main["uri"] = 1;
// @ts-expect-error -- a bookmark's subject is an address
const wrongSubject: community.lexicon.bookmarks.bookmark.Main["subject"] = 1;
// @ts-expect-error -- no such aspect
const wrongAspect: Crop["aspect"] = "3:1";
void [wrongName, wrongRef, wrongSubject, wrongAspect];

const reads = (parsed: { readonly success: boolean }) => parsed.success;
const at = "2026-01-01T00:00:00.000Z";
console.log(
  JSON.stringify([
    reads(sh.unset.actor.profile.$safeParse(fromJson({ $type: "sh.unset.actor.profile", createdAt: at }))),
    reads(sh.unset.actor.profile.$safeParse(fromJson({ $type: "sh.unset.actor.profile", displayName: 1 }))),
    reads(com.atproto.repo.strongRef.$safeParse({ uri: 1 })),
    reads(community.lexicon.bookmarks.bookmark.$safeParse({ subject: "https://unset.sh", createdAt: at, $type: "community.lexicon.bookmarks.bookmark" })),
    ASPECTS["2:1"],
  ]),
);
`,
  );
  await typeChecks(reader);
  expect(JSON.parse(await ran(reader, "bun", "reads.ts"))).toEqual([true, false, false, true, [2, 1]]);
}, 60_000);

test("Hello builds to one module that passes its own tests", async () => {
  await ran(project, "bun", "build", "backend.js", "--format=esm", "--outfile=built/backend.js");
  await cp(join(project, "backend.test.ts"), join(project, "built/backend.test.ts"));
  await cp(join(project, "manifest.json"), join(project, "built/manifest.json"));
  const { code, stderr } = await run(join(project, "built"), "bun", "test");
  expect(stderr).toContain(" 0 fail");
  expect(code).toBe(0);
});

test("the installed command accepts Hello, and refuses a manifest that names an operation twice", async () => {
  const cli = join(project, "node_modules/.bin/unset-plugin");
  const accepted = await run(project, cli, "validate", ".");
  expect(accepted.code).toBe(0);
  expect(accepted.stdout).toStartWith("ok: hello ");
  const manifest = await json(join(project, "manifest.json"));
  const operations = manifest.operations as string[];
  await mkdir(join(project, "twice"), { recursive: true });
  await cp(join(project, "backend.js"), join(project, "twice/backend.js"));
  await cp(join(project, "ui.html"), join(project, "twice/ui.html"));
  await writeFile(
    join(project, "twice/manifest.json"),
    JSON.stringify({ ...manifest, operations: [...operations, operations[0]] }),
  );
  const refused = await run(project, cli, "validate", "twice");
  expect(refused.code).toBe(1);
  expect(refused.stderr).toStartWith(`refused: operations[${operations.length}]: `);
});
