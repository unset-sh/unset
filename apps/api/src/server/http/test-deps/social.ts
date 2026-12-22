// Fakes for the social graph, bookmarks and trust.
import type { InternalApiDeps } from "../internal-api.ts";
import { unused } from "./unused.ts";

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
    sync: unused("graph.sync"),
    ask: unused("graph.ask"),
    end: unused("graph.end"),
    answer: unused("graph.answer"),
    removeFollower: unused("graph.removeFollower"),
    inbox: unused("graph.inbox"),
    chosen: unused("graph.chosen"),
    choose: unused("graph.choose"),
    closed: () => Promise.resolve({ ok: true, value: new Set() }),
    safety: unused("graph.safety"),
    block: unused("graph.block"),
    unblock: unused("graph.unblock"),
    mute: unused("graph.mute"),
    hidden: unused("graph.hidden"),
  },
  bookmarks: {
    list: unused("bookmarks.list"),
    find: unused("bookmarks.find"),
    add: unused("bookmarks.add"),
    remove: unused("bookmarks.remove"),
  },
} satisfies Partial<InternalApiDeps>;
