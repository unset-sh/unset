// The permission table (domains/authz/test-permission-cases.ts) on OpenFGA. Another implementation of the decision
// joins `IMPLEMENTATIONS` with its own `record` and `authorizer`, and answers the same cases: as the rules require, since
// only OpenFGA is let off its known defects. Fails, never skips, without a server (FGA_URL, FGA_KEY).
import { beforeAll, describe, expect, test } from "bun:test";
import { grantOf, OPERATION_NAMES } from "@unset-sh/plugin-contract";
import { type Authorizer, type Principal, principalOf, type Resource } from "../../domains/authz/index.ts";
import {
  type Asker,
  EVERY_ACTION,
  type Happened,
  PERMISSION_CASES,
  type PermissionCase,
} from "../../domains/authz/test-permission-cases.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { authzLevel, readVisibility } from "../../domains/page/visibility.ts";
import { startTestOpenFga } from "./test-store.ts";

type Implementation = {
  /** Records what happened to `did`, as the running system would before the next decision. */
  record(did: Did, happened: Happened): Promise<void>;
  readonly authorizer: Pick<Authorizer, "may">;
  /** The same decision when what it decides from cannot be reached. */
  readonly down: Pick<Authorizer, "may">;
};

async function onOpenFga(): Promise<Implementation> {
  const { access, down } = await startTestOpenFga(fetch);
  return {
    async record(did, happened) {
      if (happened === "signed in") {
        await access.facts.recordProfileOwner(did);
        await access.facts.recordAccountOwner(did);
      } else if (happened === "erased") await access.facts.forgetMember(did);
      else if ("page" in happened)
        await access.facts.recordProfileVisibility(did, authzLevel(readVisibility({ visibility: happened.page })));
      else {
        const { plugin, may } = happened;
        const operations = OPERATION_NAMES.filter((name) => may?.operations.includes(grantOf(name)));
        await access.plugins.project(did, plugin, may === null ? null : { enabled: may.enabled, operations });
      }
    },
    authorizer: access.authorizer,
    down: down.authorizer,
  };
}

/** `hasKnownDefects`: gives today's wrong answer where a case names one. Only OpenFGA does; it leaves with them. */
const IMPLEMENTATIONS = { OpenFGA: { start: onOpenFga, hasKnownDefects: true } };

const MEMBER = parseDid("did:plc:zzzzzzzzzzzzzzzzzzzzzzzz") as Did;
let made = 0;
/** A member no other case has touched, so no case sees another's facts. */
const newMember = () =>
  parseDid(
    `did:plc:${(made++)
      .toString(4)
      .replace(/./g, (d) => "abcd"[Number(d)] ?? "")
      .padStart(24, "e")}`,
  ) as Did;

const principal = (asker: Asker, owner: Did): Principal =>
  asker === "visitor" ? principalOf(null) : principalOf({ did: asker === "owner" ? owner : MEMBER });

const resource = (owner: Did, { kind, plugin }: PermissionCase["asked"]): Resource => ({
  kind,
  id: plugin === undefined ? owner : `${owner}/${plugin}`,
});

describe.each(Object.entries(IMPLEMENTATIONS))("permissions decided by %s", (_name, { start, hasKnownDefects }) => {
  let on: Implementation;
  beforeAll(async () => {
    on = await start();
    await on.record(MEMBER, "signed in");
  });

  const titled = (each: PermissionCase) =>
    hasKnownDefects && each.defect !== undefined
      ? `KNOWN DEFECT until ${each.defect.fixedIn}: ${each.name}: must ${each.expected}, answers ${each.defect.today}`
      : `${each.name}: ${each.expected}`;

  test.each(PERMISSION_CASES.map((each) => [titled(each), each] as const))(
    "%s",
    async (_title, { given, asker, asked, defect, ...rule }) => {
      const expected = hasKnownDefects && defect !== undefined ? defect.today : rule.expected;
      const owner = newMember();
      for (const happened of given) await on.record(owner, happened);
      expect(await on.authorizer.may(principal(asker, owner), asked.action, resource(owner, asked))).toBe(expected);
    },
  );

  test("with nothing to decide from, no action is allowed or denied to anyone", async () => {
    const owner = newMember();
    for (const asked of EVERY_ACTION) {
      for (const asker of ["owner", "member", "visitor"] as const) {
        const decision = await on.down.may(principal(asker, owner), asked.action, resource(owner, asked));
        expect({ asker, action: asked.action, decision }).toEqual({
          asker,
          action: asked.action,
          decision: "unavailable",
        });
      }
    }
  });
});
