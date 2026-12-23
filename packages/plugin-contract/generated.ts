// Generated from packages/lexicons/lexicons/sh/unset/plugin by packages/plugin-contract/generate.ts. Do not edit.
import { sh } from "@unset-sh/lexicons";

const lex = sh.unset.plugin;

export const CALLS = {
  "sh.unset.plugin.bookmark.add": {
    grant: "bookmark_add",
    input: lex.bookmark.add.$input.schema,
    output: lex.bookmark.add.$output.schema,
  },
  "sh.unset.plugin.bookmark.list": {
    grant: "bookmark_list",
    input: lex.bookmark.list.$params,
    output: lex.bookmark.list.$output.schema,
  },
  "sh.unset.plugin.bookmark.remove": {
    grant: "bookmark_remove",
    input: lex.bookmark.remove.$input.schema,
    output: lex.bookmark.remove.$output.schema,
  },
  "sh.unset.plugin.notify": { grant: "notify", input: lex.notify.$input.schema, output: lex.notify.$output.schema },
  "sh.unset.plugin.profile.read": {
    grant: "profile_read",
    input: lex.profile.read.$params,
    output: lex.profile.read.$output.schema,
  },
  "sh.unset.plugin.settings.read": {
    grant: "settings_read",
    input: lex.settings.read.$params,
    output: lex.settings.read.$output.schema,
  },
  "sh.unset.plugin.storage.read": {
    grant: "storage_read",
    input: lex.storage.read.$params,
    output: lex.storage.read.$output.schema,
  },
  "sh.unset.plugin.storage.write": {
    grant: "storage_write",
    input: lex.storage.write.$input.schema,
    output: lex.storage.write.$output.schema,
  },
} as const;

export const EVENTS = {
  "sh.unset.plugin.event.profileChanged": { grant: "event_profile_changed", input: lex.event.profileChanged.main },
} as const;

export const GRANTS = [
  "bookmark_add",
  "bookmark_list",
  "bookmark_remove",
  "event_profile_changed",
  "notify",
  "profile_read",
  "settings_read",
  "storage_read",
  "storage_write",
] as const;

export type OperationTypes = {
  "sh.unset.plugin.bookmark.add": {
    input: sh.unset.plugin.bookmark.add.$InputBody;
    output: sh.unset.plugin.bookmark.add.$OutputBody;
  };
  "sh.unset.plugin.bookmark.list": {
    input: sh.unset.plugin.bookmark.list.$Params;
    output: sh.unset.plugin.bookmark.list.$OutputBody;
  };
  "sh.unset.plugin.bookmark.remove": {
    input: sh.unset.plugin.bookmark.remove.$InputBody;
    output: sh.unset.plugin.bookmark.remove.$OutputBody;
  };
  "sh.unset.plugin.event.profileChanged": { input: sh.unset.plugin.event.profileChanged.Main; output: never };
  "sh.unset.plugin.notify": { input: sh.unset.plugin.notify.$InputBody; output: sh.unset.plugin.notify.$OutputBody };
  "sh.unset.plugin.profile.read": {
    input: sh.unset.plugin.profile.read.$Params;
    output: sh.unset.plugin.profile.read.$OutputBody;
  };
  "sh.unset.plugin.settings.read": {
    input: sh.unset.plugin.settings.read.$Params;
    output: sh.unset.plugin.settings.read.$OutputBody;
  };
  "sh.unset.plugin.storage.read": {
    input: sh.unset.plugin.storage.read.$Params;
    output: sh.unset.plugin.storage.read.$OutputBody;
  };
  "sh.unset.plugin.storage.write": {
    input: sh.unset.plugin.storage.write.$InputBody;
    output: sh.unset.plugin.storage.write.$OutputBody;
  };
};
