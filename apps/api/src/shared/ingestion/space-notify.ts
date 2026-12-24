import { createHmac, timingSafeEqual } from "node:crypto";
import { sh } from "@unset-sh/lexicons";
import { parseDid, type Did } from "../identity/index.ts";

export type Registration = { readonly endpoint: string; readonly token: string };

/** The spaces unset asks to hear about: a member's inbox (graph) and their private space (settings). */
export type Watched = { readonly owner: Did; readonly kind: "inbox" | "private" };

const KINDS = { [sh.unset.space.inbox.$nsid]: "inbox", [sh.unset.space.private.$nsid]: "private" } as const;

export function watchedSpace(space: string): Watched | null {
  const [scheme, did, type, skey, ...rest] = space.split("/");
  const owner = parseDid(did ?? "");
  const kind = KINDS[type as keyof typeof KINDS];
  return scheme === "at:space" && owner !== null && kind !== undefined && skey === "self" && rest.length === 0
    ? { owner, kind }
    : null;
}

const DAY_MS = 24 * 60 * 60_000;
/**
 * The days a token is taken, that of its making included. Every member's spaces are registered again once a day, so a
 * token in use is never this old; one that a host kept, or that leaked, is worth nothing after.
 */
const TOKEN_DAYS = 3;

/**
 * A token is `<day it ends, from 1970>.<mac over it and the space>`. It is the same all day: a space host keeps a
 * registration for each token, and tells of a change once for each (@atproto/pds 0.6.0).
 */
export function createSpaceNotify(key: Uint8Array, endpoint: string, now: () => number = Date.now) {
  const today = () => Math.floor(now() / DAY_MS);
  const tokenOf = (space: string, until: number) =>
    `${until}.${createHmac("sha256", key).update(`space-notify\n${space}\n${until}`).digest("base64url")}`;
  return {
    registration: (space: string): Registration | undefined => {
      return watchedSpace(space) === null ? undefined : { endpoint, token: tokenOf(space, today() + TOKEN_DAYS) };
    },
    owner(space: string, token: string): Watched | null {
      const watched = watchedSpace(space);
      if (watched === null) return null;
      const until = Number(token.split(".", 1)[0]);
      if (!Number.isSafeInteger(until) || until <= today()) return null;
      const [given, expected] = [Buffer.from(token), Buffer.from(tokenOf(space, until))];
      return given.length === expected.length && timingSafeEqual(given, expected) ? watched : null;
    },
  };
}

export type SpaceNotify = ReturnType<typeof createSpaceNotify>;
