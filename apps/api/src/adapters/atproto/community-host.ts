// The community accounts unset holds on its PDS (docs/protocol/community.md), acting as each one with the password
// only it keeps (adapters/postgres/community-accounts.ts). A new account needs an invite code; the API never holds the
// PDS's admin password. Every call goes through the egress guard, as calls to members' PDSes do.
import { randomBytes } from "node:crypto";
import { AtpAgent } from "@atproto/api";
import { sh } from "@unset-sh/lexicons";
import type { CommunityHost, Member } from "../../domains/community/community.ts";
import { type Role, roleOf } from "../../domains/community/roles.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import type { CommunityAccounts } from "../postgres/community-accounts.ts";
import { xrpc } from "./pds/space-client.ts";

const SPACE_TYPE = sh.unset.space.community.$nsid;
const ROLE = sh.unset.community.role.$nsid;
const spaceOf = (did: Did) => `at:space/${did}/${SPACE_TYPE}/main`;
const isNotFound = (error: unknown) =>
  ["RecordNotFound", "RepoNotFound"].includes(String((error as { error?: unknown })?.error));

export type CommunityHostOptions = {
  readonly service: URL;
  readonly inviteCode: string;
  readonly fetch: Fetch;
  readonly accounts: CommunityAccounts;
  readonly log: Logger;
};

export function createCommunityHost({
  service,
  inviteCode,
  fetch: guarded,
  accounts,
  log,
}: CommunityHostOptions): CommunityHost {
  // shortcut: one signed-in agent per community per process, refreshed by AtpAgent itself; each replica signs in once
  // per community, against the PDS's createSession limit. Keep sessions in Valkey when replicas or communities grow.
  const agents = new Map<Did, Promise<AtpAgent>>();
  const agentOf = (did: Did) => {
    const held = agents.get(did);
    if (held !== undefined) return held;
    const made = (async () => {
      const password = await accounts.password(did);
      if (password === null) throw new Error("not a community unset holds");
      const agent = new AtpAgent({ service, fetch: Object.assign(guarded, { preconnect: () => undefined }) });
      await agent.login({ identifier: did, password });
      return agent;
    })();
    agents.set(did, made);
    made.catch(() => agents.delete(did));
    return made;
  };
  const now = () => new Date().toISOString();

  async function setMember(agent: AtpAgent, community: Did, member: Did, role: Role | null, by?: Did) {
    const space = spaceOf(community);
    if (role === null) {
      await xrpc(agent, "com.atproto.memberspace.removeMembers", { body: { space, dids: [member] } });
    } else {
      await xrpc(agent, "com.atproto.memberspace.putMembers", {
        body: { space, members: [{ did: member, read: true, write: false }] },
      });
    }
    const key = { space, repo: community, collection: ROLE, rkey: member };
    if (role === null || role === "member") {
      await xrpc(agent, "com.atproto.space.deleteRecord", { body: key }).catch((error: unknown) => {
        if (!isNotFound(error)) throw error;
      });
      return;
    }
    const record = {
      $type: ROLE,
      subject: member,
      role,
      ...(by === undefined ? {} : { assignedBy: by }),
      createdAt: now(),
    };
    await xrpc(agent, "com.atproto.space.putRecord", { body: { ...key, record } });
  }

  return {
    async found({ handle, founder, name }) {
      const password = randomBytes(32).toString("base64url");
      const created = await guarded(new URL("/xrpc/com.atproto.server.createAccount", service), {
        method: "POST",
        headers: { "content-type": "application/json" },
        // The PDS asks for an email; the reserved .invalid domain (RFC 2606) can never receive one.
        body: JSON.stringify({ handle, password, inviteCode, email: `${handle}@communities.invalid` }),
      }).catch(() => null);
      if (created === null) return { ok: false, reason: "unavailable" };
      const body = (await created.json().catch(() => ({}))) as { did?: unknown; error?: unknown };
      if (!created.ok || typeof body.did !== "string") {
        if (body.error === "HandleNotAvailable") return { ok: false, reason: "handle_taken" };
        log.warn("community.found_refused", { status: created.status, reason: String(body.error ?? "") });
        return { ok: false, reason: "unavailable" };
      }
      const did = body.did as Did;
      // Kept before anything else, so an account made is never one unset cannot reach.
      await accounts.insert(did, password);
      try {
        const agent = await agentOf(did);
        await xrpc(agent, "com.atproto.space.createSpace", {
          body: { spaceType: SPACE_TYPE, skey: "main", policy: { $type: "com.atproto.memberspace.policy" } },
        });
        await setMember(agent, did, founder, "owner", founder);
        const at = now();
        await agent.com.atproto.repo.applyWrites({
          repo: did,
          writes: [
            {
              $type: "com.atproto.repo.applyWrites#create",
              collection: sh.unset.community.declaration.$nsid,
              rkey: "self",
              value: { $type: sh.unset.community.declaration.$nsid, version: 1, space: spaceOf(did), createdAt: at },
            },
            {
              $type: "com.atproto.repo.applyWrites#create",
              collection: sh.unset.actor.profile.$nsid,
              rkey: "self",
              value: { $type: sh.unset.actor.profile.$nsid, displayName: name, createdAt: at },
            },
            {
              $type: "com.atproto.repo.applyWrites#create",
              collection: sh.unset.actor.page.$nsid,
              rkey: "self",
              value: { $type: sh.unset.actor.page.$nsid, cards: [], createdAt: at },
            },
          ],
        });
        return { ok: true, did };
      } catch (error) {
        // The account and its row stay; founding it again under another handle is the member's retry.
        log.warn("community.setup_failed", { kind: error instanceof Error ? error.name : "unknown" });
        return { ok: false, reason: "unavailable" };
      }
    },

    holds: (did) => accounts.has(did),

    async members(community) {
      try {
        const agent = await agentOf(community);
        const space = spaceOf(community);
        const dids: Did[] = [];
        let cursor: string | undefined;
        // shortcut: at most 10 pages of 100 members; page past that when a community grows larger.
        for (let page = 0; page < 10; page++) {
          const listed = await xrpc(agent, "com.atproto.memberspace.listMembers", {
            query: { space, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
          });
          for (const member of (listed.members ?? []) as { did?: unknown; read?: unknown }[])
            if (typeof member.did === "string" && member.read === true) dids.push(member.did as Did);
          cursor = typeof listed.cursor === "string" && listed.cursor !== "" ? listed.cursor : undefined;
          if (cursor === undefined) break;
        }
        const roles = new Map<string, Role>();
        cursor = undefined;
        for (let page = 0; page < 10; page++) {
          const listed = await xrpc(agent, "com.atproto.space.listRecords", {
            query: {
              space,
              repo: community,
              collection: ROLE,
              limit: 100,
              ...(cursor === undefined ? {} : { cursor }),
            },
          });
          for (const { rkey, value } of (listed.records ?? []) as {
            rkey?: unknown;
            value?: { subject?: unknown; role?: unknown };
          }[])
            if (typeof rkey === "string" && value?.subject === rkey) roles.set(rkey, roleOf(value.role));
          cursor = typeof listed.cursor === "string" && listed.cursor !== "" ? listed.cursor : undefined;
          if (cursor === undefined) break;
        }
        return dids.map((did): Member => ({ did, role: roles.get(did) ?? "member" }));
      } catch {
        return null;
      }
    },

    async publicPages(community) {
      try {
        const agent = await agentOf(community);
        // shortcut: one page of 100; a community has few pages.
        const { data } = await agent.com.atproto.repo.listRecords({
          repo: community,
          collection: sh.unset.actor.page.$nsid,
          limit: 100,
        });
        return data.records.map((record) => ({
          rkey: record.uri.split("/").pop() ?? "",
          cid: record.cid,
          value: record.value,
        }));
      } catch {
        return null;
      }
    },

    async putPage(community, store, rkey, record, base) {
      const collection = sh.unset.actor.page.$nsid;
      try {
        const agent = await agentOf(community);
        if (store === "public") {
          // The repo checks the version itself: a stale swapRecord is InvalidSwap (checked 2026-12-07, protocol doc).
          try {
            if (record === null) {
              if (base === null) return { ok: true, cid: null };
              await agent.com.atproto.repo.deleteRecord({ repo: community, collection, rkey, swapRecord: base });
              return { ok: true, cid: null };
            }
            const { data } = await agent.com.atproto.repo.putRecord({
              repo: community,
              collection,
              rkey,
              record,
              ...(base === null ? {} : { swapRecord: base }),
            });
            return { ok: true, cid: data.cid };
          } catch (error) {
            if ((error as { error?: unknown })?.error === "InvalidSwap") return { ok: false, reason: "conflict" };
            throw error;
          }
        }
        // The space has no swap; the caller holds the community's lock, so this read and the write are not interleaved.
        const space = spaceOf(community);
        const key = { space, repo: community, collection, rkey };
        const stored = await xrpc(agent, "com.atproto.space.getRecord", { query: key }).catch((error: unknown) => {
          if (isNotFound(error)) return null;
          throw error;
        });
        const current = stored === null || typeof stored.cid !== "string" ? null : stored.cid;
        if (current !== base) return { ok: false, reason: "conflict" };
        if (record === null) {
          if (current !== null) await xrpc(agent, "com.atproto.space.deleteRecord", { body: key });
          return { ok: true, cid: null };
        }
        const put = await xrpc(agent, "com.atproto.space.putRecord", { body: { ...key, record } });
        return { ok: true, cid: typeof put.cid === "string" ? put.cid : null };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },

    async setMember(community, member, role) {
      try {
        await setMember(await agentOf(community), community, member, role);
        return true;
      } catch {
        return false;
      }
    },
  };
}
