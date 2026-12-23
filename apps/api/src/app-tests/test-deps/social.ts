// Fakes for the social graph, bookmarks and trust.
import type { InternalApiDeps } from "../../app.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { GraphPort } from "../../modules/graph/contracts.ts";
import { unused } from "./unused.ts";

/** `access` as the graph it is on answers `side`, with nothing ended, so a test says each side once. */
async function accessOfSides(this: Pick<GraphPort, "side">, viewer: Did, owner: Did): ReturnType<GraphPort["access"]> {
  const closed = new Set<never>();
  const [follow, friend] = await Promise.all([this.side(viewer, owner, "follow"), this.side(viewer, owner, "friend")]);
  if (!follow.ok) return { ok: true, value: { closed, sides: follow } };
  if (!friend.ok) return { ok: true, value: { closed, sides: friend } };
  return {
    ok: true,
    value: { closed, sides: { ok: true, value: { follow: follow.value, friend: friend.value } } },
  };
}

/** `blocked` as the graph it is on answers `safety`. */
async function blockedOfSafety(this: Pick<GraphPort, "safety">, me: Did, other: Did): ReturnType<GraphPort["blocked"]> {
  const read = await this.safety(me, other);
  return read.ok ? { ok: true, value: read.value.blocked } : read;
}

export const socialDefaults = {
  // Every caller is an established member unless a test says otherwise.
  trust: {
    allow: () => Promise.resolve("ok"),
    refund: () => Promise.resolve(),
    mayMessage: () => Promise.resolve("ok"),
    newcomer: () => Promise.resolve(false),
  },
  trustStatus: {
    review: unused("trustStatus.review"),
    used: unused("trustStatus.used"),
  },
  graph: {
    // No follow or friendship unless a test says so.
    side: () => Promise.resolve({ ok: true, value: "none" }),
    access: accessOfSides,
    blocked: blockedOfSafety,
    relationship: unused("graph.relationship"),
    sync: unused("graph.sync"),
    ask: unused("graph.ask"),
    end: unused("graph.end"),
    answer: unused("graph.answer"),
    removeFollower: unused("graph.removeFollower"),
    inbox: unused("graph.inbox"),
    chosen: unused("graph.chosen"),
    choose: unused("graph.choose"),
    safety: unused("graph.safety"),
    block: unused("graph.block"),
    unblock: unused("graph.unblock"),
    mute: unused("graph.mute"),
    hidden: unused("graph.hidden"),
  },
  bookmarks: {
    list: unused("bookmarks.list"),
    matching: unused("bookmarks.matching"),
    save: unused("bookmarks.save"),
    unsave: unused("bookmarks.unsave"),
  },
} satisfies Partial<InternalApiDeps>;
