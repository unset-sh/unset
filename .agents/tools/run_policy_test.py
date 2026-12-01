#!/usr/bin/env python3
"""The launcher passes extra CLI arguments only as each tool's `allow` policy permits."""

import importlib.util
import json
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest

TOOLS = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("run", TOOLS / "run.py")
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)
CLI = json.loads((TOOLS / "launchers.json").read_text())["cli"]


def verdict(name, *extra):
    """Return None when allowed, or the refusal message."""
    try:
        run.check_arguments(name, CLI[name], list(extra))
    except SystemExit as stopped:
        return str(stopped)
    return None


class CatalogTests(unittest.TestCase):
    def test_every_cli_states_a_policy(self):
        for name, entry in CLI.items():
            self.assertIn("allow", entry, name + " has no argument policy")
            self.assertTrue(entry["allow"] == "any" or isinstance(entry["allow"], (list, dict)), name)

    def test_no_extra_arguments_is_always_fine(self):
        for name in CLI:
            self.assertIsNone(verdict(name), name)


class RefusalTests(unittest.TestCase):
    def test_tools_that_write_outward_take_nothing(self):
        for name in ("fga", "vercel-cli", "langfuse"):
            self.assertIn("takes no extra arguments", verdict(name, "model", "write"), name)

    def test_a_cli_without_a_policy_is_refused(self):
        with self.assertRaises(SystemExit):
            run.check_arguments("x", {}, ["anything"])

    def test_trivy_scans_files_only(self):
        self.assertIsNone(verdict("trivy", "--version"))
        self.assertIsNone(verdict("trivy", "fs", "--severity", "HIGH,CRITICAL", "--format=json", "apps/api"))
        self.assertIn("command not allowed", verdict("trivy", "image", "alpine"))
        self.assertIn("command not allowed", verdict("trivy", "server"))
        self.assertIn("flag not allowed", verdict("trivy", "fs", "--server", "http://x", "."))
        self.assertIn("flag not allowed", verdict("trivy", "fs", "--output", "x", "."))
        self.assertIn("leaves the repository", verdict("trivy", "fs", "/etc"))
        self.assertIn("leaves the repository", verdict("trivy", "fs", "../outside"))

    def test_ast_grep_searches_and_never_rewrites(self):
        self.assertIsNone(verdict("ast-grep", "--version"))
        self.assertIsNone(verdict("ast-grep", "run", "-p", "console.log($A)", "--lang", "ts", "apps"))
        self.assertIsNone(verdict("ast-grep", "scan", "--rule", "scripts/rule.yml", "--json"))
        for flag in ("-r", "--rewrite", "-U", "--update-all"):
            self.assertIn("flag not allowed", verdict("ast-grep", "run", "-p", "x", flag, "y"), flag)
        self.assertIn("command not allowed", verdict("ast-grep", "new"))

    def test_semgrep_scans_without_fixes_or_uploads(self):
        self.assertIsNone(verdict("semgrep-cli", "scan", "--config", "p/typescript", "--json", "apps"))
        for flag in ("--autofix", "--dry-run", "--login", "--publish-token"):
            self.assertIn("flag not allowed", verdict("semgrep-cli", "scan", flag), flag)
        self.assertIn("command not allowed", verdict("semgrep-cli", "login"))
        self.assertIn("URL", verdict("semgrep-cli", "scan", "--config", "https://example.invalid/rules"))

    def test_impeccable_runs_only_the_read_only_commands(self):
        self.assertIsNone(verdict("impeccable", "--version"))
        self.assertIsNone(verdict("impeccable", "context"))
        self.assertIsNone(verdict("impeccable", "context", "--target", "apps/web"))
        self.assertIsNone(verdict("impeccable", "detect", "apps/web/src", "--json"))
        for command in ("live", "generate", "hooks", "init", "update", "install", "login", "telemetry", "health", "pin"):
            self.assertIn("command not allowed", verdict("impeccable", command), command)
        self.assertIn("flag not allowed", verdict("impeccable", "context", "--write"))
        self.assertIn("URL", verdict("impeccable", "detect", "https://example.com"))
        self.assertIn("leaves the repository", verdict("impeccable", "detect", "/etc"))

    def test_malformed_values(self):
        self.assertIn("needs a value", verdict("trivy", "fs", "--severity"))
        self.assertIn("takes no value", verdict("trivy", "fs", "--quiet=1"))
        self.assertIn("looks like a flag", verdict("trivy", "fs", "--severity", "--quiet"))
        self.assertIn("unexpected argument", verdict("trivy", "--version", "extra"))

    def test_playwright_keeps_its_scripts_but_not_the_users_browser(self):
        self.assertIsNone(verdict("playwright-cli", "open", "http://localhost:3000"))
        self.assertIsNone(verdict("playwright-cli", "run-code", "async page => { await page.click('button') }"))
        self.assertIsNone(verdict("playwright-cli", "eval", "document.title"))
        self.assertIn("attach", verdict("playwright-cli", "attach", "--cdp=chrome"))
        self.assertIn("--cdp", verdict("playwright-cli", "open", "--cdp=http://localhost:9222"))
        self.assertIn("--extension", verdict("playwright-cli", "open", "--extension=chrome"))
        self.assertIn("only localhost", verdict("playwright-cli", "goto", "https://example.com"))
        self.assertIn("only localhost", verdict("playwright-cli", "run-code", "p => p.goto('https://example.com/x')"))
        self.assertIsNone(verdict("playwright-cli", "goto", "http://127.0.0.1:5173/a"))
        self.assertIsNone(verdict("playwright-cli", "goto", "http://app.localhost:3000"))
        self.assertIn("only localhost", verdict("playwright-cli", "goto", "http://localhost.evil.example"))

    def test_chrome_devtools_cannot_connect_to_an_existing_browser(self):
        self.assertIsNone(verdict("chrome-devtools-cli", "navigate_page", "--url", "http://localhost:3000"))
        for flag in ("--browser-url=http://localhost:9222", "--autoConnect", "--ws-endpoint=ws://localhost:1/x"):
            self.assertIn("flag not allowed", verdict("chrome-devtools-cli", flag), flag)

    def test_shadcn_svelte_adds_local_and_pinned_components_only(self):
        self.assertIsNone(verdict("shadcn-svelte", "add", "button", "--cwd", "apps/web"))
        self.assertIn("only localhost", verdict("shadcn-svelte", "add", "https://example.com/r/x.json"))

    def test_openspec_cannot_send_feedback(self):
        self.assertIsNone(verdict("openspec", "list", "--json"))
        self.assertIn("feedback", verdict("openspec", "feedback", "hello"))

    def test_repomix_stays_on_this_checkout(self):
        self.assertIsNone(verdict("repomix-cli", "--include", "apps/api/**", "--style", "xml"))
        for flag in ("--remote=https://github.com/a/b", "--remote", "--mcp", "--remote-branch=main"):
            self.assertIn("flag not allowed", verdict("repomix-cli", flag), flag)
        self.assertIn("only localhost", verdict("repomix-cli", "https://github.com/a/b"))

    def test_graphify_takes_no_remote_urls(self):
        self.assertIsNone(verdict("graphify-cli", "query", "may"))
        self.assertIn("only localhost", verdict("graphify-cli", "add", "https://example.com/x"))


class CommandLineTests(unittest.TestCase):
    def test_refusal_comes_before_the_runtime_is_looked_up(self):
        # An empty HOME has no launcher approval file, so a stale approval on a developer's machine cannot interfere.
        with tempfile.TemporaryDirectory() as home:
            environment = {"HOME": home, "PATH": os.environ.get("PATH", ""), "LANG": "C"}
            done = subprocess.run(
                [sys.executable, str(TOOLS / "run.py"), "fga", "model", "write"],
                capture_output=True,
                text=True,
                env=environment,
            )
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("takes no extra arguments", done.stdout + done.stderr)


if __name__ == "__main__":
    unittest.main()
