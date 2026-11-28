// Drizzle Kit 1.0.0-rc.6 (https://orm.drizzle.team/docs/drizzle-config-file) writes named migration folders from
// the app schema in packages/db and Better Auth's schema here; `migrate.ts` applies them with
// drizzle-orm's own migrator. Never `drizzle-kit migrate` or `push`: those run without our lock and checks.
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: ["../../packages/db/src/schema.ts", "./src/adapters/auth/schema.ts"],
  out: "./src/adapters/postgres/migrations",
});
