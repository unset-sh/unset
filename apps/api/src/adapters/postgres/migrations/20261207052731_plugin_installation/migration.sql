-- phase: expand
-- A member's installation of a plugin: whether it is enabled and the Core operations they granted it. The record of
-- authority; OpenFGA holds a projection (packages/authz model/plugins.fga) and a plugin's call needs both, so a failed
-- or late projection write never grants more than this row. Keyed by DID, deleted by member erasure (member-rows.ts).
-- Personal data: which plugins a member uses; basis, the member's choice, withdrawn by removing the plugin.
CREATE TABLE "app"."plugin_installation" (
	"did" types.did,
	"plugin" text,
	"enabled" boolean NOT NULL,
	"operations" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "plugin_installation_pkey" PRIMARY KEY("did","plugin"),
	CONSTRAINT "plugin_installation_plugin" CHECK ("plugin" ~ '^[a-z][a-z0-9-]{1,39}$'),
	CONSTRAINT "plugin_installation_operations" CHECK (jsonb_typeof("operations") = 'array')
);
--> statement-breakpoint
-- backend lists, installs, changes and removes a member's installations. Column lists, so a later column is not granted.
GRANT SELECT (did, plugin, enabled, operations, updated_at),
  INSERT (did, plugin, enabled, operations, updated_at),
  UPDATE (enabled, operations, updated_at) ON app.plugin_installation TO backend;
GRANT DELETE ON app.plugin_installation TO backend;
