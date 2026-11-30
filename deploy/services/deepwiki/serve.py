#!/usr/bin/env python3
"""Start the pinned DeepWiki processes after the repository guard. CORS is Traefik's (traefik.yaml)."""

import os
import signal
import subprocess
import sys
import time


def main():
    os.chdir("/app")
    node_env = os.environ.copy()
    node_env["PORT"] = "3000"
    node_env["HOSTNAME"] = "0.0.0.0"
    node = subprocess.Popen(["node", "server.js"], cwd="/app", env=node_env)
    api = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import repo_policy; repo_policy.install(); import runpy; runpy.run_module('api.main', run_name='__main__')",
        ],
        cwd="/app",
    )
    status = 1
    try:
        while True:
            if node.poll() is not None:
                status = node.returncode if node.returncode is not None else 1
                break
            if api.poll() is not None:
                status = api.returncode if api.returncode is not None else 1
                break
            time.sleep(0.5)
    finally:
        for proc in (node, api):
            if proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
        for proc in (node, api):
            try:
                proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()
    raise SystemExit(status)


if __name__ == "__main__":
    main()
