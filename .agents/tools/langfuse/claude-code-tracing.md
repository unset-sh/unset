# Trace Claude Code sessions in Langfuse

Alex's Mac sends each Claude Code session to the homelab Langfuse project
(`unset-homelab`) with Langfuse's own plugin. Use the traces to see per-specialist
cost, model, tool use and failures, and to compare runs before and after a prompt
change. Nothing here changes the repository's settings, so cloud sessions and
other contributors are not traced.

Sources, read 2026-11-30: the [Langfuse Claude Code integration](https://langfuse.com/integrations/developer-tools/claude-code),
the [plugin README](https://github.com/langfuse/Claude-Observability-Plugin/blob/b1619f994240ad49de4a97caa01d7d7853944fc0/README.md)
(MIT, v1.2.2) and the Claude Code [plugin](https://code.claude.com/docs/en/discover-plugins)
and [marketplace](https://code.claude.com/docs/en/plugin-marketplaces) documentation.

## How it works

The plugin registers a Claude Code hook. After each response it reads the local
transcript and sends one trace per prompt to Langfuse: model, token usage and cost,
tool inputs and outputs, skills (tag `skill:<name>`), and subagent transcripts nested
under the turn that started them. It is not OTLP and uses no proxy.

**What leaves your Mac:** prompts, replies and tool output, in full and cut at
`CC_LANGFUSE_MAX_CHARS` (20000). This includes every `claude -p` call that another
hook starts, and the prompt it sends: in the first test, a repository hook sent its
whole git diff to a Haiku call and that call was traced too. The plugin has no masking. The only destination is
`LANGFUSE_BASE_URL`, which must be our homelab VM. Never point it at Langfuse Cloud:
the default base URL is the EU cloud, so an unset value would send sessions there.
Do not trace a session that handles secrets, users' personal data or private messages.

## Setup (once, on your Mac)

1. Create a new API key pair in Langfuse (project `unset-homelab`, Settings, API
   Keys) over the private tunnel, with the "Application" role, which can send
   traces, not the default "Developer" role. The read-only MCP key on the VM is not
   reused. The key never enters the repository, a prompt or a chat.
2. Keep the tunnel to the VM up while you work, using the web tunnel in
   [the deployment record](../../../deploy/services/langfuse/deployment.md)
   (`http://127.0.0.1:13000`). Run its commands from the repository root: they read
   `$PWD/.agents/tools/langfuse/known_hosts`, and elsewhere SSH reports no known
   host key. With it down the hook logs the failure and exits
   without slowing Claude Code.
3. Run `claude plugin list`. If an older copy such as `langfuse-observability@synced`
   (synced from a claude.ai account) is installed, it defaults to Langfuse Cloud and
   its options do not reach a copy loaded under another identity. Claude Code did not
   load it once the local copy was installed ("the copy on this machine takes
   precedence"); still disable it, so it can never run on its own.
4. Have [`uv`](https://docs.astral.sh/uv/) on `PATH`. The plugin installs the
   Langfuse SDK from PyPI on first run.
5. Add the marketplace pinned to the reviewed tag, then install at user scope:

   ```sh
   claude plugin marketplace add langfuse/Claude-Observability-Plugin#v1.2.2
   claude plugin install langfuse-observability@langfuse-observability --scope user
   ```

   Claude Code's auto-mode safety check refuses to let an agent run these two
   commands, so a person runs them.

6. Configure the plugin. In a session run `/plugin configure langfuse-observability@langfuse-observability`
   and enter the public key, the secret key (kept in the OS keychain) and
   `LANGFUSE_BASE_URL=http://127.0.0.1:13000`. Also set `CC_LANGFUSE_CAPTURE_IMAGES`
   to `false`: image upload needs the separate media tunnel on port 19090. From a
   terminal, `claude plugin configure langfuse-observability@langfuse-observability --values-stdin`
   takes a JSON object of strings. Set the base URL before the keys, and pipe the
   secret from its source, never as an argument.
7. Restart Claude Code. Check `~/.claude/state/langfuse_hook.log` (set
   `CC_LANGFUSE_DEBUG=true` for detail) and look for the trace in the Langfuse UI.

Install at user scope only. Never add the plugin to the project's
`.claude/settings.json`: that file is committed to a public repository, and the
plugin would then be enabled for every contributor and cloud session.

## Pinning and updates

Claude Code can pin a marketplace to a branch or tag with `#ref`, not to a commit
SHA, and `plugin install` takes no version. A tag can be moved, so after install
confirm the installed commit is `b1619f994240ad49de4a97caa01d7d7853944fc0` (tag
`v1.2.2`, "bump to v1.2.2"). Updates are manual for this marketplace; do not enable
auto-update. To take a new version, review its diff first, then change the tag here
in the same pull request that records the new commit.

## Naming the specialist

A trace records the specialist. The "Tool: Agent" span has `subagent_type` in its
metadata and the nested "Subagent: ..." span has `agent_type`, for example
`dependency-auditor`. Filter or group on those. Each turn also records the model,
tokens, cost, `git_branch`, `project`, `cwd` and `session_id`, with the tag
`claude-code`. No user id is set unless `LANGFUSE_USER_ID` is.

## Turn it off

```sh
claude plugin disable langfuse-observability@langfuse-observability --scope user
```

## Verified

On 2026-11-30 a real `claude -p` session that called the `dependency-auditor`
specialist sent a trace to the homelab Langfuse about ten seconds later, from
plugin v1.2.2 at the pinned commit, with the secret key kept in the keychain.
Cloud sessions are not traced, because the VM is private.
