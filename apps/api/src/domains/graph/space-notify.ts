import { createHmac, timingSafeEqual } from "node:crypto";
import { parseDid, type Did } from "../identity/index.ts";
import { INBOX, spaceOf } from "./types.ts";

export type Registration = { readonly endpoint: string; readonly token: string };

export function inboxOwner(space: string): Did | null {
  const did = parseDid(space.split("/")[1] ?? "");
  return did !== null && space === spaceOf(did, INBOX) ? did : null;
}

export function createSpaceNotify(key: Uint8Array, endpoint: string) {
  const tokenOf = (space: string) => createHmac("sha256", key).update(`space-notify\n${space}`).digest();
  return {
    registration(space: string): Registration | undefined {
      return inboxOwner(space) === null ? undefined : { endpoint, token: tokenOf(space).toString("base64url") };
    },
    owner(space: string, token: string): Did | null {
      const did = inboxOwner(space);
      if (did === null) return null;
      const given = Buffer.from(token, "base64url");
      const expected = tokenOf(space);
      return given.length === expected.length && timingSafeEqual(given, expected) ? did : null;
    },
  };
}

export type SpaceNotify = ReturnType<typeof createSpaceNotify>;
