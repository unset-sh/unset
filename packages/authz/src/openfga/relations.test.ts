import { expect, test } from "bun:test";
import { loadModel, relationsOf } from "./model.ts";

test("a model with a relation the stored one lacks lists differently", async () => {
  const shipped = await loadModel();
  const stale = {
    type_definitions: shipped.type_definitions.map(({ relations: _drop, ...t }) => t),
  };
  expect(relationsOf(stale)).not.toEqual(relationsOf(shipped));
  expect(relationsOf(shipped)).toContain("profile#can_read");
});
