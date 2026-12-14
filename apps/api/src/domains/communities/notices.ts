import type { Did } from "../identity/index.ts";

export const ADMINS_ASKED = 10;

export type CommunityNotice = "community_join_request" | "community_accepted";

export type CommunityNoticeDeps = {
  readonly holders: (group: Did, limit: number) => Promise<readonly Did[]>;
  readonly admits: (member: Did, group: Did) => Promise<boolean>;
  readonly tell: (to: Did, reason: CommunityNotice, community: string | undefined) => Promise<void>;
};

export type CommunityNotices = {
  readonly requested: (group: Did, handle: string, requester: Did) => Promise<void>;
  readonly admitted: (handle: string, member: Did) => Promise<void>;
};

const TOPIC = /^[\x21-\x7e]{1,64}$/;
const topicOf = (handle: string): string | undefined => (TOPIC.test(handle) ? handle : undefined);

export function createCommunityNotices({ holders, admits, tell }: CommunityNoticeDeps): CommunityNotices {
  const admitting = async (member: Did, group: Did) =>
    (await admits(member, group).catch(() => false)) ? member : null;
  return {
    async requested(group, handle, requester) {
      const asked = (await holders(group, ADMINS_ASKED)).filter((member) => member !== requester);
      const admins = (await Promise.all(asked.map((member) => admitting(member, group)))).filter(
        (admin) => admin !== null,
      );
      const topic = topicOf(handle);
      await Promise.all(admins.map((admin) => tell(admin, "community_join_request", topic).catch(() => undefined)));
    },
    async admitted(handle, member) {
      await tell(member, "community_accepted", topicOf(handle));
    },
  };
}
