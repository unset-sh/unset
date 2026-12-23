-- phase: expand
-- Every time a plugin's package was approved, or the plugin switched off for everyone, and by whom (ADR 0014). The row
-- with the highest change is how a plugin stands, and names the one package that may run. An image from before this table
-- reads no row, so it honours neither.
CREATE TABLE "app"."plugin_switch" (
	"author" text,
	"plugin" text,
	"change" integer,
	"off" boolean NOT NULL,
	"package" text,
	"reason" text NOT NULL,
	"operator" text NOT NULL,
	"db_user" text DEFAULT session_user NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_switch_pkey" PRIMARY KEY("author","plugin","change"),
	CONSTRAINT "plugin_switch_author" CHECK ("author" ~ '^did:' AND length("author") <= 2048),
	CONSTRAINT "plugin_switch_plugin" CHECK ("plugin" ~ '^[a-z][a-z0-9-]{1,39}$'),
	CONSTRAINT "plugin_switch_change" CHECK ("change" > 0),
	CONSTRAINT "plugin_switch_package" CHECK ("off" = ("package" IS NULL) AND "package" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "plugin_switch_reason" CHECK (length("reason") BETWEEN 1 AND 500),
	CONSTRAINT "plugin_switch_operator" CHECK (length("operator") BETWEEN 1 AND 100)
);
--> statement-breakpoint
-- backend only reads it: an operator writes with the migrator's login, and nothing changes or deletes a row.
GRANT SELECT ON app.plugin_switch TO backend;
