// The plugin contract (packages/plugin-contract) names each grant; OpenFGA's model must hold a relation pair for each,
// or a member's grant would project to a relation that does not exist and every call would be refused.
import { expect, test } from "bun:test";
import { PLUGIN_OPERATIONS } from "@unset-sh/authz";
import { grantOf, OPERATION_NAMES } from "@unset-sh/plugin-contract";

const model = await Bun.file(
  new URL("../../../../../packages/authz/model/plugins.fga", import.meta.url),
).text();
const grants = OPERATION_NAMES.map(grantOf);

test("every contract grant has its granted_ and can_ relations in the model", () => {
  for (const grant of grants) {
    expect(model).toContain(`define granted_${grant}: [member]`);
    expect(model).toContain(
      `define can_${grant}: granted_${grant} and enabled`,
    );
  }
});

test("authz projects exactly the contract's grants", () => {
  expect([...PLUGIN_OPERATIONS].toSorted()).toEqual(
    [...new Set(grants)].toSorted(),
  );
});
