// How a member proves it is them again before something that cannot be undone: a passkey, or a code by email. Each part
// has its routes, schemas and contracts in its own folder.
import { Elysia } from "elysia";
import * as confirmation from "./confirmation/index.ts";
import * as passkey from "./passkey/index.ts";

export type SecurityDeps = passkey.PasskeyDeps & confirmation.ConfirmationDeps;

export const plugin = (deps: SecurityDeps) =>
  new Elysia({ name: "security" }).use(passkey.plugin(deps)).use(confirmation.plugin(deps));
