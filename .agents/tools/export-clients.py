#!/usr/bin/env python3
"""Export the repository MCP catalog to Codex and Claude Code configuration."""

import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / ".agents/tools"
WRAPPER = 'exec python3 "$(git rev-parse --show-toplevel)/.agents/tools/run.py" "$@"'
PROFILES = {
    "web": ["svelte", "playwright", "eslint"],
    "browser-debug": ["chrome-devtools"],
    "security": ["semgrep", "trivy-mcp", "ast-grep-mcp"],
    "refactor": ["context7", "graphify", "serena-refactor", "ast-grep-mcp"],
    "docs": ["deepwiki", "better-auth-docs", "langfuse-docs"],
    "packaging": ["repomix"],
    "github": ["github"],
    "storage": ["rustfs"],
    "database": ["postgres-mcp"],
    "drizzle": ["drizzle"],
    "vercel": ["vercel"],
    "openfga": ["openfga-docs"],
    "observability": ["langfuse-project"],
    "documentation": ["deepwiki-generation"],
}


BASE_SETTINGS = TOOLS / "settings.base.json"
# https://code.claude.com/docs/en/permissions (read 2026-11-27): deny is checked
# before allow, and a broader deny wins. mcp__<server>__* would also deny every
# enabled tool, so that wildcard is only for a server with no enabled tools.
PERMISSION_LISTS = ("allow", "ask", "deny")


def toml_value(key, value):
    line = key + " = " + json.dumps(value)
    if isinstance(value, list) and len(line) > 120:
        return key + " = [\n" + "".join("  " + json.dumps(item) + ",\n" for item in value) + "]"
    return line


def claude_tool(server, tool):
    return "mcp__" + server + "__" + tool


def claude_rules(catalog):
    allow = []
    deny = []
    for name, spec in catalog["servers"].items():
        enabled = spec.get("enabled_tools", [])
        disabled = spec.get("disabled_tools", [])
        if not enabled:
            deny.append(claude_tool(name, "*"))
            continue
        blocked = set(disabled)
        for tool in enabled:
            if tool not in blocked:
                allow.append(claude_tool(name, tool))
        for tool in disabled:
            deny.append(claude_tool(name, tool))
    return allow, deny


def load_base_settings():
    if not BASE_SETTINGS.is_file():
        raise SystemExit("Missing hand-maintained Claude settings: .agents/tools/settings.base.json")
    text = BASE_SETTINGS.read_text()
    if not text.strip():
        return {}
    data = json.loads(text)
    if not isinstance(data, dict):
        raise SystemExit(".agents/tools/settings.base.json must be a JSON object")
    return data


def permission_list(source, key):
    if key not in source:
        return []
    value = source[key]
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise SystemExit("Claude permission " + key + " must be a list of strings")
    return value


def merge_claude_settings(generated, base):
    base_permissions = base.get("permissions", {})
    if not isinstance(base_permissions, dict):
        raise SystemExit(".agents/tools/settings.base.json permissions must be an object")
    generated_permissions = generated.get("permissions", {})
    permissions = {}
    for key in PERMISSION_LISTS:
        merged = []
        for item in permission_list(generated_permissions, key) + permission_list(base_permissions, key):
            if item not in merged:
                merged.append(item)
        if merged:
            permissions[key] = merged
    for key, value in base_permissions.items():
        if key not in PERMISSION_LISTS:
            permissions[key] = value
    result = {}
    for key, value in base.items():
        if key == "permissions" or key.startswith("_"):
            continue
        result[key] = value
    result["permissions"] = permissions
    return result


def outputs():
    catalog = json.loads((TOOLS / "launchers.json").read_text())
    claude = {"mcpServers": {}}
    codex = ["# Exported from .agents/tools/launchers.json by .agents/tools/export-clients.py."]
    entries = {}
    for name, spec in catalog["servers"].items():
        codex += ["", "[mcp_servers." + name + "]"]
        if "url" in spec:
            entry = {"type": "http", "url": spec["url"]}
            codex.append("url = " + json.dumps(spec["url"]))
        else:
            args = ["-c", WRAPPER, "unset-mcp", name]
            entry = {"type": "stdio", "command": "sh", "args": args}
            codex += ['command = "sh"', toml_value("args", args)]
            forwarded = spec.get("requires_env", []) + spec.get("forward_env", [])
            if forwarded:
                codex.append(toml_value("env_vars", forwarded))
        entries[name] = entry
        if spec["default_enabled"]:
            claude["mcpServers"][name] = entry
        codex.append("enabled = " + str(spec["default_enabled"]).lower())
        codex += ["startup_timeout_sec = 60", "tool_timeout_sec = 120"]
        codex.append(toml_value("enabled_tools", spec.get("enabled_tools", [])))
        if spec.get("disabled_tools"):
            codex.append(toml_value("disabled_tools", spec["disabled_tools"]))
    allow, deny = claude_rules(catalog)
    settings = merge_claude_settings({"permissions": {"allow": allow, "deny": deny}}, load_base_settings())
    files = {
        ROOT / ".mcp.json": json.dumps(claude, indent=2) + "\n",
        ROOT / ".codex/config.toml": "\n".join(codex) + "\n",
        ROOT / ".claude/settings.json": json.dumps(settings, indent=2) + "\n",
    }
    for name, servers in PROFILES.items():
        profile = {"mcpServers": {server: entries[server] for server in servers}}
        files[TOOLS / "profiles" / (name + ".mcp.json")] = json.dumps(profile, indent=2) + "\n"
    return files


def main():
    if sys.argv[1:] not in ([], ["--check"]):
        raise SystemExit("Usage: python3 .agents/tools/export-clients.py [--check]")
    check = sys.argv[1:] == ["--check"]
    mismatches = []
    for path, contents in outputs().items():
        if check:
            if not path.exists() or path.read_text() != contents:
                mismatches.append(str(path.relative_to(ROOT)))
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(contents)
    if mismatches:
        raise SystemExit("MCP exports differ: " + ", ".join(mismatches))
    print("MCP client exports " + ("match" if check else "written"))


if __name__ == "__main__":
    main()
