// The caller's notification settings: which senders' notifications are shown and counted on the badge. Stored in
// their private space; each route asks the authorizer about the caller's own account first.
import { Elysia } from "elysia";
import type { Authorizer } from "../../../shared/authz/index.ts";
import { authz } from "../../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../../shared/http/problem.ts";
import { unreachable } from "../../../utils/unreachable.ts";
import type { SessionsPort } from "../../session/contracts.ts";
import type { NotificationSettingsPort } from "./contracts.ts";
import {
  SettingsBody,
  SettingsConflict,
  SettingsEditBody,
  SettingsFailed,
  SettingsInvalid,
  SettingsRefused,
} from "./model.ts";

export type NotificationSettingsDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly notificationSettings: NotificationSettingsPort;
  readonly authorizer: Authorizer;
};

export function plugin({ sessions, notificationSettings, authorizer }: NotificationSettingsDeps) {
  const responses = {
    200: SettingsBody,
    401: SettingsRefused[401],
    403: SettingsRefused[403],
    502: SettingsFailed,
    503: SettingsRefused[503],
    ...ALWAYS,
  };
  return new Elysia({ name: "notification-settings" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/notification-settings",
      {
        authz: { resource: "account", action: "read_notifications", whileInactive: "own account" },
        response: responses,
        detail: {
          summary: "The senders that may notify the caller, and whether each is shown and counted",
          description:
            "Security, people, and each plugin the caller installed that holds the notify grant, read with the " +
            "caller's `sh.unset.notification.settings/self`. No entry means shown and counted. Security is locked.",
          tags: ["notifications"],
        },
      },
      async ({ session, status }) => {
        const result = await notificationSettings.list(session.did);
        if (result.ok) return { data: result.sources };
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .patch(
      "/me/notification-settings",
      {
        authz: { resource: "account", action: "manage_notifications", whileInactive: "own account" },
        parse: "json",
        body: SettingsEditBody,
        response: { ...responses, 409: SettingsConflict, 422: SettingsInvalid },
        detail: {
          summary: "Change whether senders are shown and counted",
          description:
            "Sets the fields given for each sender listed and keeps the rest. Security, or a sender not listed, is " +
            "refused as invalid_request. A record changed elsewhere since it was read answers conflict; read again.",
          tags: ["notifications"],
        },
      },
      async ({ session, body, status }) => {
        const result = await notificationSettings.edit(session.did, body.changes);
        if (result.ok) return { data: result.sources };
        if (result.reason === "invalid_request") return status(422, problem(422, "invalid_request"));
        if (result.reason === "conflict") return status(409, problem(409, "conflict"));
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    );
}
