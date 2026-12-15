import { createHmac, timingSafeEqual } from "node:crypto";
import { sh } from "@unset-sh/lexicons";
import { parseDid, type Did } from "../identity/index.ts";
import { INBOX } from "./types.ts";

export type Registration = { readonly endpoint: string; readonly token: string };

/** The spaces unset asks to hear about: a member's inbox (graph) and their private space (settings). */
export type Watched = { readonly owner: Did; readonly kind: "inbox" | "private" };

const KINDS = { [INBOX]: "inbox", [sh.unset.space.private.$nsid]: "private" } as const;

export function watchedSpace(space: string): Watched | null {
  const [scheme, did, type, skey, ...rest] = space.split("/");
  const owner = parseDid(did ?? "");
  const kind = KINDS[type as keyof typeof KINDS];
  return scheme === "at:space" && owner !== null && kind !== undefined && skey === "self" && rest.length === 0
    ? { owner, kind }
    : null;
}

export function createSpaceNotify(key: Uint8Array, endpoint: string) {
  const tokenOf = (space: string) => createHmac("sha256", key).update(`space-notify\n${space}`).digest();
  return {
    registration: (space: string): Registration | undefined => {
      return watchedSpace(space) === null ? undefined : { endpoint, token: tokenOf(space).toString("base64url") };
    },
    owner(space: string, token: string): Watched | null {
      const watched = watchedSpace(space);
      if (watched === null) return null;
      const given = Buffer.from(token, "base64url");
      const expected = tokenOf(space);
      return given.length === expected.length && timingSafeEqual(given, expected) ? watched : null;
    },
  };
}

export type SpaceNotify = ReturnType<typeof createSpaceNotify>;
