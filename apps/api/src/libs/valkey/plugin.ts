// The Valkeys, shared as `valkey`. Routes get the readiness probe only: the options hold the Valkey passwords.
import { Elysia } from "elysia";
import type { Valkeys } from "./create.ts";

export const valkey = (valkeys: Valkeys) =>
  new Elysia({ name: "libs.valkey" }).decorate("valkey", { ready: valkeys.ready });
