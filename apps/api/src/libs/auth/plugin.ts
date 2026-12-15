// Better Auth's own connection, shared as `authDatabase`. Routes get the readiness probe only: the pool's options hold
// the backend_auth password.
import { Elysia } from "elysia";
import type { AuthDatabase } from "./database.ts";

export const authDatabase = (database: AuthDatabase) =>
  new Elysia({ name: "libs.auth-database" }).decorate("authDatabase", { ready: database.ready });
