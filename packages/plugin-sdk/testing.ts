// A Core for a plugin's own tests and the dev runner: it answers every operation as Core does for one member, from
// memory, checking each input against its lexicon. What it does not model: other members' profiles, the hourly
// notice and bookmark windows (it counts each for the whole fake), bookmarks the member saved themselves
// and who decides permissions. Past the calls a run may make it answers
// `denied`, as Core does.
import {
  type Input,
  isOperation,
  LIMITS,
  type Manifest,
  type OperationName,
  parseInput,
  settingValues,
} from "@unset-sh/plugin-contract";
import type { Core, OperationResult } from "./index.ts";

export type FakeProfile = { readonly did: string; readonly displayName?: string; readonly handle?: string };

export type FakeCoreOptions = {
  readonly manifest: Manifest;
  /** What the member granted: nothing by default, so a test says what its plugin was allowed. */
  readonly granted?: readonly OperationName[];
  readonly profile?: FakeProfile;
  readonly stored?: Readonly<Record<string, object>>;
  /** The member's options as Core stored them; defaults fill in the rest. */
  readonly settings?: Readonly<Record<string, unknown>>;
};

export type FakeNotice = Input<"sh.unset.plugin.notify">;
const EXAMPLE_PROFILE: FakeProfile = {
  did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
  displayName: "Ada",
  handle: "ada.example.com",
};

const refuse = (error: Exclude<OperationResult, { ok: true }>["error"]): OperationResult => ({ ok: false, error });

export function fakeCore(options: FakeCoreOptions) {
  const { manifest } = options;
  const granted = new Set(options.granted);
  const profile = options.profile ?? EXAMPLE_PROFILE;
  const stored = new Map<string, object>(Object.entries(options.stored ?? {}));
  const notices: FakeNotice[] = [];
  const bookmarks = new Set<string>();
  let saved = 0;
  const calls: { readonly operation: unknown; readonly input: unknown; readonly result: OperationResult }[] = [];

  const size = () => new TextEncoder().encode(JSON.stringify(Object.fromEntries(stored))).length;

  const answer = (operation: unknown, input: unknown): OperationResult => {
    if (!isOperation(operation) || !manifest.operations.includes(operation)) return refuse("undeclared");
    if (!granted.has(operation)) return refuse("denied");
    switch (operation) {
      case "sh.unset.plugin.event.profileChanged":
        return refuse("undeclared");
      case "sh.unset.plugin.profile.read": {
        const params = parseInput(operation, input);
        if (params === null) return refuse("invalid");
        return params.did === undefined || params.did === profile.did
          ? { ok: true, value: profile }
          : refuse("not_found");
      }
      case "sh.unset.plugin.storage.read": {
        const params = parseInput(operation, input);
        if (params === null) return refuse("invalid");
        const value = stored.get(params.key);
        return { ok: true, value: value === undefined ? { key: params.key } : { key: params.key, value } };
      }
      case "sh.unset.plugin.storage.write": {
        const body = parseInput(operation, input);
        if (body === null || typeof body.value !== "object" || body.value === null) return refuse("invalid");
        const before = stored.get(body.key);
        stored.set(body.key, structuredClone(body.value));
        if (size() <= LIMITS.storedBytes) return { ok: true, value: {} };
        if (before === undefined) stored.delete(body.key);
        else stored.set(body.key, before);
        return refuse("too_large");
      }
      case "sh.unset.plugin.settings.read":
        if (parseInput(operation, input) === null) return refuse("invalid");
        return { ok: true, value: { values: settingValues(manifest.settings, options.settings) } };
      case "sh.unset.plugin.notify": {
        const body = parseInput(operation, input);
        if (body === null) return refuse("invalid");
        if (notices.length >= LIMITS.noticesPerHour) return refuse("rate_limited");
        notices.push(body);
        return { ok: true, value: {} };
      }
      case "sh.unset.plugin.bookmark.add": {
        const body = parseInput(operation, input);
        if (body === null) return refuse("invalid");
        if (saved >= LIMITS.bookmarksPerHour) return refuse("rate_limited");
        saved += 1;
        bookmarks.add(body.subject);
        return { ok: true, value: {} };
      }
    }
  };

  const call = (operation: unknown, input: unknown): Promise<OperationResult> => {
    const result = calls.length >= LIMITS.callsPerRun ? refuse("denied") : answer(operation, input);
    calls.push({ operation, input, result });
    return Promise.resolve(structuredClone(result));
  };

  return { core: { call } as Core, call, stored, notices, bookmarks, calls };
}
