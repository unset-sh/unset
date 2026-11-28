# GitHub access

Use the existing GitHub app connection for this workspace. Alex selected that connection; it already has
access to the private `unset-sh/unset` repository. No new personal access token (PAT), OAuth login or
credential copy is required. The separately installed native GitHub MCP server remains inactive. The app
connection belongs to its host client; its presence does not automatically authenticate Claude Code or a
separate native MCP process.

The installed native binary is GitHub MCP Server **2.2.0**, built from
[`67d4dc489700ec955ad255d098396dd86c729523`](https://github.com/github/github-mcp-server/tree/67d4dc489700ec955ad255d098396dd86c729523),
released on 2026-11-16 under the
[MIT licence](https://github.com/github/github-mcp-server/blob/67d4dc489700ec955ad255d098396dd86c729523/LICENSE).
[Runtime records](../services.json) retain its download and binary checksums. Keep native activation a
separate decision if the existing connection lacks a required capability.

## Native authentication options

The official release binary includes GitHub's OAuth application. On `github.com`, it can authenticate
without a PAT or a separately registered application. It prefers browser authorization with PKCE and a
loopback callback on a random port; device authorization is the fallback for headless use. A login attempt
is bounded to five minutes. An explicitly supplied `GITHUB_PERSONAL_ACCESS_TOKEN` takes precedence.
See the pinned [OAuth guide](https://github.com/github/github-mcp-server/blob/67d4dc489700ec955ad255d098396dd86c729523/docs/oauth-login.md)
and [flow implementation](https://github.com/github/github-mcp-server/blob/67d4dc489700ec955ad255d098396dd86c729523/internal/oauth/flow.go).

Native OAuth tokens and refresh state live in memory for one stdio process, with no native token-file or
keychain cache. Separate client processes and restarts need authentication again. Ending a process does
not revoke the authorization held by GitHub. This differs from any authentication persistence managed by
a hosted MCP client or the existing app connection.
See the [session manager](https://github.com/github/github-mcp-server/blob/67d4dc489700ec955ad255d098396dd86c729523/internal/oauth/manager.go).

## Scope of repository reads

For a future native OAuth connection restricted to the requested read toolsets, this is the reviewed
argument set, **not an active configuration**:

```text
stdio --read-only --toolsets=repos,issues,pull_requests,actions,dependabot,code_security --oauth-scopes=repo
```

`repo` is the smallest OAuth scope covering these private-repository operations. It includes
`security_events`, which the alert tools require. Reading Actions workflows, runs and logs does not need
the `workflow` scope for editing workflow files. Repository issue metadata should include both
`owner=unset-sh` and `repo=unset`; organisation-only issue metadata can additionally require `read:org`.
See the pinned [tool catalogue and scope declarations](https://github.com/github/github-mcp-server/blob/67d4dc489700ec955ad255d098396dd86c729523/README.md),
[scope implications](https://github.com/github/github-mcp-server/blob/67d4dc489700ec955ad255d098396dd86c729523/pkg/scopes/scopes.go)
and [argument-dependent policies](https://github.com/github/github-mcp-server/blob/67d4dc489700ec955ad255d098396dd86c729523/pkg/github/tool_scopes.go).

OAuth `repo` grants repository **write** privileges as well as reads, across repositories available to the
authorization. Neither `--read-only` nor `--toolsets` restricts that underlying grant to `unset-sh/unset`;
they limit the server's exposed operations. `--lockdown-mode` filters content by author permissions and is
also not a repository allowlist. Alert reads still depend on repository permissions and enabled features.
See GitHub's [OAuth scope definitions](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps).

Do not accept the native default scope set implicitly. Although help text describes a full supported set,
the pinned [default definitions](https://github.com/github/github-mcp-server/blob/67d4dc489700ec955ad255d098396dd86c729523/pkg/scopes/scopes.go#L84-L110)
request these ten scopes:

```text
repo,read:org,read:user,user:email,read:packages,write:packages,read:project,project,gist,notifications
```

If a future native connection requires a credential limited to one private repository, a separately
approved fine-grained PAT can select only `unset-sh/unset` with read access to Contents, Issues, Pull
requests, Actions, Dependabot alerts and Code scanning alerts; Metadata read is automatic. Add Checks or
Commit statuses read only for the specific PR status/check methods needed. No such token is needed for
the current app connection. Do not extract or reuse another client's credentials.
See GitHub's [fine-grained token permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens),
[Dependabot alert permissions](https://docs.github.com/en/rest/dependabot/alerts?apiVersion=2022-11-28#list-dependabot-alerts-for-a-repository)
and [code-scanning alert permissions](https://docs.github.com/en/rest/code-scanning/code-scanning?apiVersion=2022-11-28#list-code-scanning-alerts-for-a-repository).

The native version/help and pinned authentication/scope source were checked on 2026-11-27. No native
login, credential read, private API probe or auth/configuration change was performed for this review.
