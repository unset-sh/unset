// Pictures read from the network pass the same check as uploads before Unset serves them (Alex, 2026-12-02): a
// profile may be any AT Protocol account's, so a picture can reach the PDS without ever passing an upload here. The
// verdict is kept by the file's SHA-256, so each file is checked once. It fails closed: with no check mounted, a check
// that throws or cannot answer, nothing is served.
import { createHash } from "node:crypto";
import { parseDid } from "../identity/index.ts";
import type { PictureCheck } from "./upload.ts";

/** Verdicts by file hash. A miss, or a cache that cannot answer, means checking again. */
export type CheckVerdicts = {
  get(hash: string): Promise<"clear" | "refused" | undefined>;
  set(hash: string, verdict: "clear" | "refused"): Promise<void>;
};

type Read<R extends string> =
  { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly reason: R };

/** `read`, answering only files the check clears: a refused file is `not_found`, an unanswered check `unavailable`. */
export function checkedRead<A extends [did: string, ...rest: unknown[]], R extends string>(
  read: (...args: A) => Promise<Read<R>>,
  check: PictureCheck | undefined,
  verdicts: CheckVerdicts | undefined,
): (...args: A) => Promise<Read<R | "not_found" | "unavailable">> {
  return async (...args) => {
    const result = await read(...args);
    if (!result.ok) return result;
    const did = parseDid(args[0]);
    if (did === null) return { ok: false, reason: "not_found" };
    if (check === undefined) return { ok: false, reason: "unavailable" };
    const hash = createHash("sha256").update(result.bytes).digest("hex");
    let verdict = await verdicts?.get(hash).catch(() => undefined);
    if (verdict === undefined) {
      const checked = await check(did, result.bytes).catch(() => "unavailable" as const);
      if (checked === "unavailable") return { ok: false, reason: "unavailable" };
      verdict = checked;
      await verdicts?.set(hash, verdict).catch(() => undefined);
    }
    return verdict === "clear" ? result : { ok: false, reason: "not_found" };
  };
}
