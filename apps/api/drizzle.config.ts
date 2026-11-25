// Drizzle Kit's configuration (drizzle-kit 0.31.11, https://orm.drizzle.team/docs/drizzle-config-file). It writes the
// migrations into src/adapters/postgres/migrations from the two Drizzle schemas (the app schema in packages/db, Better Auth's here); `migrate.ts` applies them with
// drizzle-orm's own migrator. Never `drizzle-kit migrate` or `push`: those run without our lock and checks.
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: ["../../packages/db/src/schema.ts", "./src/adapters/auth/schema.ts"],
  out: "./src/adapters/postgres/migrations",
});
