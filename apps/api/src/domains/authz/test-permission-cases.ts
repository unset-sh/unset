// The permission decision as data: each case gives what happened to one member, in order, who asks for what, and the
// answer the rules require. libs/openfga/permissions.integration.test.ts runs the table on Postgres, which
// decides, and on OpenFGA, which is kept to go back to. Where OpenFGA alone answers something else, the case says so in
// `openFga`: that answer is never the rule, and Postgres may not give it. A case that has to change is a behaviour
// change: say so where it is changed, never adjust it to make an implementation pass.
import { GRANTS } from "@unset-sh/plugin-contract";
import { VISIBILITIES } from "@unset-sh/authz/visibility";
import type { Decision, PluginOperation, ResourceKind, Resources } from "./index.ts";

/** One thing that happened to the member the case is about. An implementation turns each into the data it decides from. */
export type Happened =
  /** They signed in, which makes them the owner of their profile and account. */
  | "signed in"
  /** Their account was erased. */
  | "erased"
  /** Their page now says this `visibility`: one of the seven levels, or a value unset does not know. */
  | { readonly page: string }
  /** What they now let one plugin do; null once they removed it. */
  | {
      readonly plugin: string;
      readonly may: { readonly enabled: boolean; readonly operations: readonly PluginOperation[] } | null;
    };

/** `owner`: the member the case is about. `member`: anyone else signed in. `visitor`: no session. */
export type Asker = "owner" | "member" | "visitor";

type Asked = {
  [K in ResourceKind]: {
    readonly kind: K;
    readonly action: Resources[K]["actions"];
    /** Which of the member's plugins, for an installation. */
    readonly plugin?: string;
  };
}[ResourceKind];

export type PermissionCase = {
  readonly name: string;
  readonly given: readonly Happened[];
  readonly asker: Asker;
  readonly asked: Asked;
  /** What the rules require, whatever is answered today. */
  readonly expected: Answer;
  /**
   * What OpenFGA alone answers instead of `expected`. With it deciding too, no reader of a page gets that answer:
   * whose page it is, and whether they are erased, is asked of Postgres first (public-page.ts).
   */
  readonly openFga?: Answer;
};
type Answer = Extract<Decision, "allow" | "deny">;

const ASKERS: readonly Asker[] = ["owner", "member", "visitor"];

/** One case for each asker: those in `allowed` are allowed and every other one is denied. */
const forEachAsker = (
  name: string,
  given: readonly Happened[],
  asked: Asked,
  allowed: readonly Asker[],
): PermissionCase[] =>
  ASKERS.map((asker) => ({
    name: `${name}: ${asker} ${asked.action}`,
    given,
    asker,
    asked,
    expected: allowed.includes(asker) ? "allow" : "deny",
  }));

/** The same cases, which OpenFGA alone allows to `allowed` against the rules. */
const allowedByOpenFga = (allowed: readonly Asker[], cases: readonly PermissionCase[]): readonly PermissionCase[] =>
  cases.map((each) =>
    each.expected === "deny" && allowed.includes(each.asker) ? { ...each, openFga: "allow" as const } : each,
  );

const read = { kind: "profile", action: "read" } as const;
const readSignedIn = { kind: "profile", action: "read_signed_in" } as const;
const update = { kind: "profile", action: "update" } as const;

const NOBODY: readonly Asker[] = [];
const OWNER: readonly Asker[] = ["owner"];
const MEMBERS: readonly Asker[] = ["owner", "member"];
const EVERYONE: readonly Asker[] = ["owner", "member", "visitor"];

/**
 * Who may read a page at each level, and its cards for signed-in members. Followers, friends and chosen people are not
 * known here: their spaces' hosts admit them (server/http/profile-permissions.integration.test.ts).
 */
const LEVELS: Record<(typeof VISIBILITIES)[number], { read: readonly Asker[]; readSignedIn: readonly Asker[] }> = {
  public: { read: EVERYONE, readSignedIn: MEMBERS },
  "signed-in": { read: MEMBERS, readSignedIn: MEMBERS },
  followers: { read: OWNER, readSignedIn: OWNER },
  friends: { read: OWNER, readSignedIn: OWNER },
  chosen: { read: OWNER, readSignedIn: OWNER },
  "only-me": { read: OWNER, readSignedIn: OWNER },
  "owner-only": { read: OWNER, readSignedIn: OWNER },
};

const profileAt = (
  name: string,
  given: readonly Happened[],
  who: { read: readonly Asker[]; readSignedIn: readonly Asker[]; update: readonly Asker[] },
) => [
  ...forEachAsker(name, given, read, who.read),
  ...forEachAsker(name, given, readSignedIn, who.readSignedIn),
  ...forEachAsker(name, given, update, who.update),
];

/** A page nobody may read or change, which OpenFGA alone opens to everyone a public page is open to. */
const closedToAll = (name: string, given: readonly Happened[]) => [
  ...allowedByOpenFga(EVERYONE, forEachAsker(name, given, read, NOBODY)),
  ...allowedByOpenFga(MEMBERS, forEachAsker(name, given, readSignedIn, NOBODY)),
  ...forEachAsker(name, given, update, NOBODY),
];

const pages: PermissionCase[] = [
  ...VISIBILITIES.flatMap((level) =>
    profileAt(`a page for ${level}`, ["signed in", { page: level }], { ...LEVELS[level], update: OWNER }),
  ),
  ...VISIBILITIES.filter((level) => level !== "public").flatMap((level) =>
    profileAt(`a public page narrowed to ${level}`, ["signed in", { page: "public" }, { page: level }], {
      ...LEVELS[level],
      update: OWNER,
    }),
  ),
  ...profileAt("a page whose level unset does not know", ["signed in", { page: "public" }, { page: "everyone" }], {
    read: OWNER,
    readSignedIn: OWNER,
    update: OWNER,
  }),
  ...profileAt("no level recorded yet", ["signed in"], { read: OWNER, readSignedIn: OWNER, update: OWNER }),
  ...profileAt("nothing recorded at all", [], { read: NOBODY, readSignedIn: NOBODY, update: NOBODY }),
  // Missing ownership denies, but in OpenFGA the level alone opens a page to its readers, whoever owns it.
  ...closedToAll("a public page with no owner recorded", [{ page: "public" }]),
  // So there a level written late, by work that began before the erasure, opens the erased member's page again.
  ...closedToAll("an erased member's page whose level is recorded after the erasure", [
    "signed in",
    { page: "public" },
    "erased",
    { page: "public" },
  ]),
  ...profileAt("an erased member's public page", ["signed in", { page: "public" }, "erased"], {
    read: NOBODY,
    readSignedIn: NOBODY,
    update: NOBODY,
  }),
  ...profileAt("a member back after an erasure", ["signed in", { page: "public" }, "erased", "signed in"], {
    read: OWNER,
    readSignedIn: OWNER,
    update: OWNER,
  }),
];

const ACCOUNT_ACTIONS = [
  "manage_security",
  "read_notifications",
  "manage_notifications",
  "delete",
  "export",
] as const satisfies readonly Resources["account"]["actions"][];

const accounts = ACCOUNT_ACTIONS.flatMap((action) => {
  const asked = { kind: "account", action } as const;
  return [
    ...forEachAsker("an account", ["signed in"], asked, OWNER),
    ...forEachAsker("an account with a public page", ["signed in", { page: "public" }], asked, OWNER),
    ...forEachAsker("an account with no owner recorded", [], asked, NOBODY),
    ...forEachAsker("an erased account", ["signed in", "erased"], asked, NOBODY),
  ];
});

const plugin = (operations: readonly PluginOperation[], enabled = true): Happened => ({
  plugin: "one",
  may: { enabled, operations },
});

const plugins = GRANTS.flatMap((action) => {
  const asked = { kind: "installation", action, plugin: "one" } as const;
  const others = GRANTS.filter((operation) => operation !== action);
  return [
    ...forEachAsker("a plugin granted only this", ["signed in", plugin([action])], asked, OWNER),
    ...forEachAsker("a plugin granted everything but this", ["signed in", plugin(others)], asked, NOBODY),
    ...forEachAsker("a plugin switched off", ["signed in", plugin(GRANTS, false)], asked, NOBODY),
    ...forEachAsker("a plugin never installed", ["signed in"], asked, NOBODY),
    ...forEachAsker(
      "another plugin than the one granted",
      ["signed in", plugin(GRANTS)],
      { ...asked, plugin: "two" },
      [],
    ),
    ...forEachAsker("a grant narrowed since", ["signed in", plugin(GRANTS), plugin(others)], asked, NOBODY),
    ...forEachAsker("a plugin removed", ["signed in", plugin(GRANTS), { plugin: "one", may: null }], asked, NOBODY),
    ...forEachAsker("an erased member's plugin", ["signed in", plugin(GRANTS), "erased"], asked, NOBODY),
  ];
});

export const PERMISSION_CASES: readonly PermissionCase[] = [...pages, ...accounts, ...plugins];

/** Every action of every resource, once: what an implementation that cannot decide must answer `unavailable` to. */
export const EVERY_ACTION: readonly Asked[] = [
  read,
  readSignedIn,
  update,
  ...ACCOUNT_ACTIONS.map((action) => ({ kind: "account", action }) as const),
  ...GRANTS.map((action) => ({ kind: "installation", action, plugin: "one" }) as const),
];
