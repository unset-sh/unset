#!/usr/bin/env python3
"""Check model digests; model pulls require an explicit target and never prune."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pull", action="store_true")
    parser.add_argument("--approved-existing-origin")
    args = parser.parse_args()
    base = os.environ.get("OLLAMA_HOST", "http://ollama:11434").rstrip("/")
    parsed = urllib.parse.urlsplit(base)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname
            or parsed.username or parsed.password or parsed.query or parsed.fragment
            or parsed.path):
        raise ValueError("Use an approved Ollama origin without credentials or a path")
    if (args.pull and base != "http://ollama:11434"
            and args.approved_existing_origin != base):
        raise ValueError("Model provisioning on an existing service requires its exact approved origin")
    lock = json.loads(Path(__file__).with_name("deepwiki-models.lock.json").read_text())
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    if args.pull:
        for model in lock["models"]:
            # Refuse a retargeted upstream tag before asking the daemon to download it.
            with opener.open(model["manifest_url"], timeout=30) as response:
                actual = "sha256:" + hashlib.sha256(response.read()).hexdigest()
            if actual != model["digest"]:
                raise ValueError("An upstream model tag changed; review and update the lock before pulling")
        for model in lock["models"]:
            request = urllib.request.Request(
                base + "/api/pull",
                data=json.dumps({"model": model["name"], "stream": True}).encode(),
                headers={"Content-Type": "application/json"},
            )
            complete = False
            with opener.open(request, timeout=900) as response:
                for line in response:
                    update = json.loads(line)
                    if "error" in update:
                        raise ValueError("Ollama model download failed; no server response body printed")
                    complete = update.get("status") == "success"
            if not complete:
                raise ValueError("Ollama did not confirm completion")
            print("Downloaded an approved local model")
    def available_models():
        with opener.open(base + "/api/tags", timeout=30) as response:
            return {m["name"]: "sha256:" + m["digest"].removeprefix("sha256:")
                    for m in json.load(response)["models"]}

    available = available_models()
    for model in lock["models"]:
        if available.get(model["name"]) != model["digest"]:
            raise ValueError("An approved base model is missing or its digest differs from the lock")
    derived_models = lock.get("derived_models", [])
    for model in derived_models:
        # Optional aliases are not required for the active provider configuration.
        if model["name"] not in available:
            continue
        if available.get(model["name"]) != model["digest"]:
            raise ValueError("An approved model is missing or its digest differs from the lock")
    print("Verified approved base and installed optional alias digests; this check does not run inference")



if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, urllib.error.URLError) as exc:
        # URLs/errors from a remote service are not safe log content.
        print("Model check failed (" + type(exc).__name__ + "); inspect configuration and model lock", file=sys.stderr)
        raise SystemExit(1)
