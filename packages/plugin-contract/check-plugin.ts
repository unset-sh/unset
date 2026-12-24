// Reads a plugin's folder as Core will: the manifest must parse and the files it names must exist.
import { join } from "node:path";
import { parseManifest } from "./manifest.ts";

/**
 * What reaches a server past the policy of a plugin's page (apps/web/src/lib/server/http/csp.ts, PLUGIN_FRAME_CSP), as it
 * is plainly written. A page can hide it, so this finds what an author did not mean to do, and whoever approves a
 * package still reads its page (docs/plugins.md, "Known limits").
 */
const PAST_POLICY = [
  ["WebRTC", /RTC(?:PeerConnection|IceTransport|DataChannel)/i],
  ["a preconnect", /preconnect/i],
  ["a DNS prefetch", /dns-prefetch/i],
] as const;

export type PluginCheck = { ok: true; summary: string } | { ok: false; problems: string[] };

export const checkPlugin = async (folder: string): Promise<PluginCheck> => {
  const raw: unknown = await Bun.file(join(folder, "manifest.json"))
    .json()
    .catch((error: unknown) => ({ unreadable: String(error) }));
  const manifest = parseManifest(raw);
  if ("refused" in manifest) return { ok: false, problems: [`${manifest.refused}: ${manifest.why}`] };
  const problems: string[] = [];
  for (const file of [manifest.backend, manifest.ui])
    if (!(await Bun.file(join(folder, file)).exists())) problems.push(`${file} is named in the manifest but missing`);
  if (problems.length > 0) return { ok: false, problems };
  const page = await Bun.file(join(folder, manifest.ui)).text();
  for (const [what, written] of PAST_POLICY)
    if (written.test(page)) problems.push(`${manifest.ui} has ${what}: a plugin's page may reach no network`);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, summary: `${manifest.name} ${manifest.version}, ${manifest.operations.length} operations` };
};
