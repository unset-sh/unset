import type { Agent } from "@atproto/api";
import { blobCid, bytesMatchCid, fromJson, sh } from "@unset-sh/lexicons";
import type { Did } from "../../../domains/identity/index.ts";
import { KEY_COPY_READ } from "../../egress/library-fetch.ts";
import { allowsKeyCopy } from "../oauth/scopes.ts";
import { isXrpcError, type PdsCall } from "./repo-record.ts";
import { context, ensureSpace, findSpace, getRecord, isNotFound, type Json, xrpc } from "./space-client.ts";

const KEY_COPY = { collection: sh.unset.chat.keyBackup.$nsid, rkey: "self" } as const;

/** The stored copy as its lexicon reads it, or null; a malformed blob link makes `fromJson` throw. */
function parsedCopy(value: unknown) {
  try {
    const parsed = sh.unset.chat.keyBackup.$safeParse(fromJson(value));
    return parsed.success ? parsed.value : null;
  } catch {
    return null;
  }
}

/** Whether the session's grant may upload the copy's file; read from the stored token, so nothing is sent. */
async function grantWritesKeyCopy(agent: Agent): Promise<boolean> {
  const session = agent.sessionManager as { getTokenInfo?: (refresh: false) => Promise<{ scope: string }> };
  const info = await session.getTokenInfo?.(false).catch(() => null);
  return info != null && allowsKeyCopy(info.scope);
}

/** What `status` tells the page: whether the space can keep a copy, the grant can write one, and the last one's facts. */
export type KeyCopyStatus = {
  readonly available: boolean;
  readonly writable: boolean;
  readonly savedAt: string | null;
  readonly keyCount: number | null;
};

/**
 * The member's encrypted copy of their chat keys (packages/lexicons/lexicons/sh/unset/chat/keyBackup.json) in their personal space, with
 * their own grant: one record that names the file, replaced by each new copy. The file is ciphertext the chat page made
 * (apps/chat matrix/recovery.ts spaceCopy); nothing here can read it. `status` says whether the grant reaches the
 * space (a PDS without spaces, or a grant without them, does not), whether it may upload the file, and when the copy
 * was made with how many keys.
 */
export function createChatKeyCopies(pdsCall: PdsCall) {
  return {
    async status(did: Did): Promise<KeyCopyStatus | "unavailable"> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => ({
          record: await getRecord(agent, did, KEY_COPY.collection, KEY_COPY.rkey),
          writable: await grantWritesKeyCopy(agent),
        }),
        { idempotent: true },
      );
      if (result.kind === "transient") return "unavailable";
      if (result.kind !== "ok") return { available: false, writable: false, savedAt: null, keyCount: null };
      const { record, writable } = result.value;
      const saved = record === null ? null : parsedCopy(record.value);
      return { available: true, writable, savedAt: saved?.createdAt ?? null, keyCount: saved?.keyCount ?? null };
    },
    /**
     * Points the record at a newly uploaded file; the PDS drops the last copy's file it no longer names. The space comes
     * first and the call is never repeated, so a refusal rarely follows an upload.
     * shortcut: a file uploaded before putRecord fails stays in the PDS's temporary store, which atproto offers no call
     * to delete (a stock PDS keeps it unserved); upload after putRecord if a PDS ever takes a record before its blob.
     */
    async save(did: Did, file: Uint8Array<ArrayBuffer>, keyCount: number, now: Date): Promise<boolean> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did);
          const uploaded = await agent.fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: file,
          });
          const answer = (await uploaded.json().catch(() => ({}))) as Json;
          if (!uploaded.ok || typeof answer.blob !== "object" || answer.blob === null)
            throw uploadRefused(uploaded, answer);
          const record = {
            $type: KEY_COPY.collection,
            backup: answer.blob,
            version: 1,
            keyCount,
            createdAt: now.toISOString(),
          };
          if (!sh.unset.chat.keyBackup.$safeParse(fromJson(record)).success) throw new Error("key copy record");
          await xrpc(agent, "com.atproto.space.putRecord", { body: { space, repo: did, ...KEY_COPY, record } });
        },
        { idempotent: false },
      );
      return result.kind === "ok";
    },
    /** The file the record names, only when its bytes are the ones its CID names; null when there is no copy. */
    async read(did: Did): Promise<Uint8Array | null | "unavailable"> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await findSpace(agent, did);
          if (space === undefined) return null;
          const record = await getRecord(agent, did, KEY_COPY.collection, KEY_COPY.rkey);
          if (record === null) return null;
          const parsed = parsedCopy(record.value);
          if (parsed === null) return null;
          const cid = blobCid(parsed.backup);
          const path: `/${string}` = `/xrpc/com.atproto.space.getBlob?${new URLSearchParams({ space, repo: did, cid }).toString()}`;
          const response = await agent.fetchHandler(path, { method: "GET", headers: { [KEY_COPY_READ]: "1" } });
          if (!response.ok) throw new Error("key copy file unreadable");
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (!(await bytesMatchCid(cid, bytes))) throw new Error("key copy file does not match its record");
          return bytes;
        },
        { idempotent: true },
      );
      return result.kind === "ok" ? result.value : "unavailable";
    },
    /**
     * Deletes the copy; true when it is gone, or the PDS has no spaces to hold one. False when the PDS refused, the grant
     * lacks the scope, or the PDS could not be reached or the grant ended: the copy may still be there.
     */
    async remove(did: Did): Promise<boolean> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await findSpace(agent, did).catch((error: unknown) => {
            if (isXrpcError(error, "MethodNotImplemented")) return undefined;
            throw error;
          });
          if (space === undefined) return;
          try {
            await xrpc(agent, "com.atproto.space.deleteRecord", { body: { space, repo: did, ...KEY_COPY } });
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }
        },
        { idempotent: true },
      );
      return result.kind === "ok";
    },
  };
}

/** An uploadBlob refusal in the shape pds-errors.ts reads, as xrpc() throws one. */
function uploadRefused(response: Response, body: Json): Error {
  const error = typeof body.error === "string" ? body.error : "";
  return Object.assign(new Error("com.atproto.repo.uploadBlob"), {
    name: error === "" ? "Error" : error,
    error,
    status: response.status,
    headers: response.headers,
  });
}
