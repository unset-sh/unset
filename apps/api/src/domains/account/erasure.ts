// Deleting a member's unset.sh account: everything unset.sh keeps about them goes, and its access to their AT Protocol
// account ends. Their AT Protocol account and its records, the private space on their PDS included, stay on their
// sign-in server; unset.sh never deletes them.
//
// No step spans the systems, so each step is safe to repeat and an erasure that fails part-way is run again from the
// start. The order keeps that retry open as long as possible: chat and the application rows first, which leave the
// session and its permission in place; then the AT Protocol grant, whose token set takes every session of the member
// with it (migration 0006); the authorization facts last. Better Auth deletes the user, accounts and passkeys after
// this returns (adapters/auth/better-auth.ts `beforeDelete`). When the grant or the facts step fails, the member is
// signed out or refused; signing in again records them anew (atproto-plugin.ts `atprotoCallback`) and the next try
// finishes the job.
import type { AuthzFacts } from "../authz/index.ts";
import type { ChatAccountStore, DeactivateChatAccount } from "../chat/account.ts";
import type { Did } from "../identity/index.ts";

/** The member being erased. The user and session ids are Better Auth's and never leave the API. */
export type ErasedMember = {
  readonly userId: string;
  readonly did: Did;
  /** Every session the member has, so rows keyed by a session id go too. */
  readonly sessionIds: readonly string[];
};

/** The rows the API's own role keeps about a member, all deleted in one transaction (adapters/postgres). */
export type MemberRows = { forget(member: ErasedMember): Promise<void> };

export type ErasurePorts = {
  readonly chatAccounts: Pick<ChatAccountStore, "find">;
  /** chat-admin's `deactivate`; undefined where chat is not configured. */
  readonly deactivateChat: DeactivateChatAccount | undefined;
  readonly rows: MemberRows;
  /** Revokes the AT Protocol grant and deletes its token set (adapters/atproto/oauth/grant.ts `end`). */
  readonly endGrant: (did: Did, deadline: AbortSignal) => Promise<void>;
  readonly facts: Pick<AuthzFacts, "forgetMember">;
};

/** The step that did not finish. Nothing after it ran; everything before it is done and safe to repeat. */
export type ErasureStep = "chat" | "rows" | "grant" | "facts";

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
      // A live Matrix account would outlive its row, so its deactivation comes first, and its failure stops here.
      const chat = await ports.chatAccounts.find(member.did);
      if (chat === null || chat.state === "deleted") return;
      if (ports.deactivateChat === undefined || !(await ports.deactivateChat(chat.localpart))) {
        throw new ErasureIncomplete("chat");
      }
    });
    await step("rows", () => ports.rows.forget(member));
  };
  await chatAndRows();
  await step("grant", () => ports.endGrant(member.did, deadline));
  // Another browser's request could have made a row or a chat account again while the sessions were still live (a
  // Search and AI save, a chat ticket). With the grant gone no session is left to do so, so one more pass is final.
  await chatAndRows();
  await step("facts", () => ports.facts.forgetMember(member.did));
}
