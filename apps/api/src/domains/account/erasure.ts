// Deleting a member's unset.sh account: everything unset.sh keeps about them goes and its access to their AT Protocol
// account ends. The account stays on their PDS, and so do its records unless the member asks for ?records=delete,
// which deletes every record unset.sh wrote there first. Step order and retry rules are in docs/domains.md.
import type { AuthzFacts } from "../authz/index.ts";
import type { ChatAccountStore } from "../chat/account.ts";
import type { ChatAccountLifecycle } from "../chat/lifecycle.ts";
import type { Did } from "../identity/index.ts";

/** The member being erased. The user and session ids are Better Auth's and never leave the API. */
export type ErasedMember = {
  readonly userId: string;
  readonly did: Did;
  /** Every session the member has, so rows keyed by a session id go too. */
  readonly sessionIds: readonly string[];
};

/**
 * The DIDs whose erasure recorded them (app.erased_member, written by MemberRows), as `backend` keeps them. A member who
 * signs in again is no longer erased; a pending erasure whose user still exists is finished by the hourly retry.
 */
export type ErasedMembers = {
  /** DIDs erased before `before`, oldest first, at most `limit`, each with when. */
  pending(before: Date, limit: number): Promise<readonly { readonly did: Did; readonly erasedAt: Date }[]>;
  /** When `did` was erased, or null once it signed in again. */
  erasedAt(did: Did): Promise<Date | null>;
  /** Forgets that `did` was erased: it signed in again. */
  returned(did: Did): Promise<void>;
};

/** The rows the API's own role keeps about a member, all deleted in one transaction (adapters/postgres). */
export type MemberRows = { forget(member: ErasedMember): Promise<void> };

export type ErasurePorts = {
  readonly chatAccounts: Pick<ChatAccountStore, "find">;
  /**
   * The chat lifecycle's erase (domains/chat/lifecycle.ts): the Matrix user deactivated and erased and the door's rows
   * deleted. Undefined where chat or its erase key is not configured.
   */
  readonly eraseChat: ChatAccountLifecycle["erase"] | undefined;
  /** Told when a chat row that is not pending goes without the lifecycle, chat not being configured. */
  readonly chatUnconfigured?: () => void;
  /**
   * Deletes what every plugin stored for the member (domains/plugins `forget`). Undefined where plugins are not
   * configured.
   */
  readonly forgetPlugins?: (did: Did) => Promise<void>;
  readonly rows: MemberRows;
  /** Revokes the AT Protocol grant and deletes its token set (adapters/atproto/oauth/grant.ts `end`). */
  readonly endGrant: (did: Did, deadline: AbortSignal) => Promise<void>;
  /**
   * Revokes unset's grants on communities that came through the member, at each group's host (adapters/atproto/group-
   * host/revoke.ts); the groups stay theirs.
   */
  readonly endGroupGrants: (did: Did) => Promise<void>;
  readonly facts: Pick<AuthzFacts, "forgetMember">;
  /**
   * Drops this process's cached DID document and handle verdict for the member once the erasure is done; other
   * processes' copies expire within DID_DOC_CACHE_TTL_S and HANDLE_VERIFY_TTL_S.
   */
  readonly forgetCaches?: (did: Did) => void;
};

/** The step that did not finish. Nothing after it ran; everything before it is done and safe to repeat. */
export type ErasureStep = "chat" | "groups" | "plugins" | "rows" | "grant" | "facts";

export class ErasureIncomplete extends Error {
  override readonly name = "ErasureIncomplete";
  readonly step: ErasureStep;
  constructor(step: ErasureStep, options?: ErrorOptions) {
    super(`erasure: ${step} did not finish`, options);
    this.step = step;
  }
}

async function step(name: ErasureStep, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (cause) {
    throw cause instanceof ErasureIncomplete ? cause : new ErasureIncomplete(name, { cause });
  }
}

/** Erases `member`, or throws ErasureIncomplete naming the step that failed. */
export async function eraseMember(ports: ErasurePorts, member: ErasedMember, deadline: AbortSignal): Promise<void> {
  const chatAndRows = async () => {
    await step("chat", async () => {
      // A live Matrix account would outlive its row, so it is erased first and a failure stops here. A row already marked
      // deleted is erased again; a pending row, or no chat configured, goes with the other rows.
      // shortcut: a pending row whose user the homeserver made just before a failed markReady leaves that empty,
      // keyless user behind; erase it through the lifecycle if the maker ever marks rows in one step with the create.
      const account = await ports.chatAccounts.find(member.did);
      if (account === null || account.state === "pending") return;
      if (ports.eraseChat === undefined) return void ports.chatUnconfigured?.();
      if (!(await ports.eraseChat(member.did))) throw new ErasureIncomplete("chat");
    });
    await step("groups", () => ports.endGroupGrants(member.did));
    // Before the rows, whose installations a plugin's run needs.
    const forgetPlugins = ports.forgetPlugins;
    if (forgetPlugins !== undefined) await step("plugins", () => forgetPlugins(member.did));
    await step("rows", () => ports.rows.forget(member));
  };
  await chatAndRows();
  await step("grant", () => ports.endGrant(member.did, deadline));
  // A request from another browser could have made a row again while sessions were live; with the grant gone, one more
  // pass is final.
  await chatAndRows();
  await step("facts", () => ports.facts.forgetMember(member.did));
  ports.forgetCaches?.(member.did);
}
