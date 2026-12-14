import type { Did } from "../identity/index.ts";

export const ADMINS_ASKED = 10;
export const HOLDERS_PAGE = 25;
export const MOST_HOLDERS_CHECKED = 200;

export type CommunityNotice = "community_join_request" | "community_accepted";

export type CommunityNoticeDeps = {
  readonly holders: (group: Did, limit: number, after?: Did) => Promise<readonly Did[]>;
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
      const admins: Did[] = [];
      let after: Did | undefined;
      for (let checked = 0; checked < MOST_HOLDERS_CHECKED && admins.length < ADMINS_ASKED;) {
        const page = await holders(group, HOLDERS_PAGE, after);
        checked += page.length;
        const asked = page.filter((member) => member !== requester);
        for (const admin of await Promise.all(asked.map((member) => admitting(member, group))))
          if (admin !== null && admins.length < ADMINS_ASKED) admins.push(admin);
        after = page.at(-1);
        if (page.length < HOLDERS_PAGE) break;
      }
      const topic = topicOf(handle);
      // One admin's failed notice never stops the others'; `tell` logs its own failures.
      // ast-grep-ignore: no-silent-catch
      await Promise.all(admins.map((admin) => tell(admin, "community_join_request", topic).catch(() => undefined)));
    },
    async admitted(handle, member) {
      await tell(member, "community_accepted", topicOf(handle));
    },
  };
}
