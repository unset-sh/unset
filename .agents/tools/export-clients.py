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
}


def toml_value(key, value):
    line = key + " = " + json.dumps(value)
    if isinstance(value, list) and len(line) > 120:
        return key + " = [\n" + "".join("  " + json.dumps(item) + ",\n" for item in value) + "]"
    return line


def outputs():
    catalog = json.loads((TOOLS / "launchers.json").read_text())
    claude = {"mcpServers": {}}
    codex = ["# Exported from .agents/tools/launchers.json by .agents/tools/export-clients.py."]
    entries = {}
    deny = []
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
        if spec.get("enabled_tools"):
            codex.append(toml_value("enabled_tools", spec["enabled_tools"]))
        for tool in spec.get("disabled_tools", []):
            deny.append("mcp__" + name + "__" + tool)
        if spec.get("disabled_tools"):
            codex.append(toml_value("disabled_tools", spec["disabled_tools"]))
    settings = {"permissions": {"deny": deny}}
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
