// The authorization model, read from model/*.fga as fga.mod lists them, and turned into the JSON OpenFGA takes with
// OpenFGA's own transformer (@openfga/syntax-transformer 0.2.2, transformModuleFilesToModel). The .fga files are
// the source; no generated JSON is committed.
import { transformer } from "@openfga/syntax-transformer";

const folder = new URL("../../model/", import.meta.url);

export const loadModel = async () => {
  const mod = transformer.transformModFileToJSON(await Bun.file(new URL("fga.mod", folder)).text());
  const files = await Promise.all(
    mod.contents.value.map(async ({ value: name }) => ({
      name,
      contents: await Bun.file(new URL(name, folder)).text(),
    })),
  );
  return transformer.transformModuleFilesToModel(files, mod.schema.value);
};

type Typed = { readonly type_definitions?: readonly { type: string; relations?: object }[] };

/** Every `type#relation` a model defines, so a stored model can be compared with the one this code ships. */
export const relationsOf = (model: Typed): string[] =>
  (model.type_definitions ?? [])
    .flatMap((t) => [t.type, ...Object.keys(t.relations ?? {}).map((r) => `${t.type}#${r}`)])
    .sort();
