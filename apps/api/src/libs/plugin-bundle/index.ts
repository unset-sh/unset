// The approved plugins, bundled with Core (ADR 0014): packages/plugins/approved.json names each one's folder, author,
// name, version and hash, the package id publish.ts prints. The files are read once, at start; the ones kept are the
// bytes that were hashed, so a file changed later changes nothing. A package that is not exactly the one approved is
// not offered and is reported, and the others are; the build's check is index.test.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Manifest, parseManifest } from "@unset-sh/plugin-contract";
import type { Approvals, CatalogEntry, PackageStore, PluginCatalog } from "../../modules/plugins/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";

/** packages/plugins, in the repository and in the image alike. */
export const APPROVED_PLUGINS = join(import.meta.dir, "../../../../../packages/plugins");

/** The largest file a package may hold, as in the package store. */
const MAX_FILE = 1024 * 1024;
/** A package's id: a SHA-256, lowercase hex. */
const HASH = /^[0-9a-f]{64}$/;
const FOLDER = /^[a-z][a-z0-9-]{1,39}$/;

type Approval = {
  readonly folder: string;
  readonly author: string;
  readonly name: string;
  readonly version: string;
  readonly hash: string;
};

const sha = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const isApproval = (value: unknown): value is Approval => {
  if (typeof value !== "object" || value === null) return false;
  const { folder, author, name, version, hash } = value as Record<string, unknown>;
  return (
    [author, name, version].every((text) => typeof text === "string") &&
    typeof folder === "string" &&
    FOLDER.test(folder) &&
    typeof hash === "string" &&
    HASH.test(hash)
  );
};

/** The approved list; null when it is not one. */
export function parseApprovals(text: string): readonly Approval[] | null {
  try {
    const raw: unknown = JSON.parse(text);
    return Array.isArray(raw) && raw.every(isApproval) ? raw : null;
  } catch {
    return null;
  }
}

type File = { readonly hash: string; readonly text: string };
type Refused = { readonly refused: string };
type Bundled = { readonly entry: CatalogEntry; readonly files: readonly File[] };

function readFile(path: string): File | Refused {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch {
    return { refused: "unreadable" };
  }
  if (bytes.length > MAX_FILE) return { refused: "too_large" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { hash: sha(bytes), text };
  } catch {
    return { refused: "not_text" };
  }
}

function readManifest(text: string): Manifest | null {
  try {
    const manifest = parseManifest(JSON.parse(text));
    return "refused" in manifest ? null : manifest;
  } catch {
    return null;
  }
}

/** A package's index, as publish.ts writes it: its SHA-256 is the package's id. */
const indexOf = (files: Readonly<Record<string, string>>): string =>
  JSON.stringify({ files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) });

/** The package in an approved folder; why not when it is not exactly the one approved. */
function readPackage(root: string, approved: Approval): Bundled | Refused {
  const folder = join(root, approved.folder);
  const manifestFile = readFile(join(folder, "manifest.json"));
  if ("refused" in manifestFile) return manifestFile;
  const manifest = readManifest(manifestFile.text);
  if (manifest === null) return { refused: "manifest" };
  if (manifest.author !== approved.author || manifest.name !== approved.name || manifest.version !== approved.version)
    return { refused: "not_the_approved_one" };
  // Both stay inside the package: parseManifest takes no path with a dot segment.
  const { backend, ui } = manifest;
  const backendFile = readFile(join(folder, backend));
  if ("refused" in backendFile) return backendFile;
  const uiFile = readFile(join(folder, ui));
  if ("refused" in uiFile) return uiFile;
  const index = indexOf({ "manifest.json": manifestFile.hash, [backend]: backendFile.hash, [ui]: uiFile.hash });
  if (sha(new TextEncoder().encode(index)) !== approved.hash) return { refused: "hash" };
  return {
    entry: { package: approved.hash, manifest, backend: backendFile.hash, ui: uiFile.hash },
    files: [backendFile, uiFile],
  };
}

/** The plugins Core offers from the approved packages under `root`, and their files. */
export function readPluginBundle(
  root: string,
  log: Pick<Logger, "error">,
): { readonly catalog: PluginCatalog & { readonly approved: Approvals }; readonly packages: PackageStore } {
  let approvals: readonly Approval[] | null;
  try {
    approvals = parseApprovals(readFileSync(join(root, "approved.json"), "utf8"));
  } catch {
    // Reported below with a list that does not parse: either way nothing is approved.
    approvals = null;
  }
  if (approvals === null) log.error("plugin.approved_list_unreadable");
  const offered = new Map<string, CatalogEntry>();
  const files = new Map<string, string>();
  for (const approved of approvals ?? []) {
    // One plugin per name, as its page and routes are named by it.
    const found = offered.has(approved.name) ? { refused: "name_taken" } : readPackage(root, approved);
    if ("refused" in found) {
      log.error("plugin.package_refused", { reason: found.refused });
      continue;
    }
    offered.set(approved.name, found.entry);
    for (const { hash, text } of found.files) files.set(hash, text);
  }
  const entries = [...offered.values()];
  return {
    catalog: {
      list: () => Promise.resolve(entries),
      // One that is approved but not offered, its files being wrong, is a fault of this build and was not taken out.
      approved: () =>
        Promise.resolve(
          approvals?.map(({ author, name }) => {
            const manifest = offered.get(name)?.manifest;
            return { author, name, operations: manifest?.author === author ? manifest.operations : null };
          }) ?? null,
        ),
    },
    packages: { file: (hash) => Promise.resolve(files.get(hash) ?? null) },
  };
}
