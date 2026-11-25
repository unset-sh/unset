// Schema pieces every module's model uses (src/modules/<feature>/model.ts).
import { t } from "elysia";

/** An object that refuses any property its schema does not name. */
export const closed = <P extends Parameters<typeof t.Object>[0]>(properties: P) =>
  t.Object(properties, { additionalProperties: false });
