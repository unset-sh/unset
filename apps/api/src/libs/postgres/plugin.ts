// The API's Postgres, shared with every module as `db`. Routes get the readiness probe only: a pool's options hold
// the database password.
import { Elysia } from "elysia";
import type { Database } from "./create.ts";

export const postgres = (database: Database) =>
  new Elysia({ name: "libs.postgres" }).decorate("db", { ready: database.ready });
