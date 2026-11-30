#!/usr/bin/env python3
"""Validate this Compose definition with synthetic settings; never contact a daemon."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


def main():
    base = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw)
        password_dir = root / "proxy-auth"
        password_dir.mkdir(mode=0o700)
        password = password_dir / "users"
        # A synthetic htpasswd line; the hash is of no real password.
        password.write_text("proxy:$2y$05$synthetic.synthetic.synthetic.synthetic.synthetic.\n")
        password.chmod(0o400)
        env = {
            "PATH": os.environ["PATH"],
            "DEEPWIKI_COMPOSE_PROJECT_NAME": "unset-deepwiki-validation",
            "DEEPWIKI_WEB_PORT": "13010",
            "DEEPWIKI_API_PORT": "18001",
            "DEEPWIKI_OLLAMA_URL": "http://ollama:11434",
            "DEEPWIKI_PROXY_USERS_FILE": str(password),
        }
        _validate(base, env, password)


def _check_routes(base, web_port):
    """Both routers match a loopback Host only; web needs the password; API serves three paths to the page's Origin."""
    text = (base / "traefik.yaml").read_text()
    block = text[text.index("  routers:\n") : text.index("  middlewares:\n")]
    routes = re.findall(r"^    (web|api):\n((?:      .*\n)+)", block, re.M)
    routers = dict(routes)
    assert set(routers) == {"web", "api"}
    for body in routers.values():
        assert "Host(`127.0.0.1`) || Host(`localhost`)" in body
    assert "operator-password" in routers["web"] and "no-upstream-cors" in routers["web"]
    origin = f"http://127.0.0.1:{web_port}"
    assert f"Header(`Origin`, `{origin}`)" in routers["api"] and "tunnel-cors" in routers["api"]
    assert f'accessControlAllowOriginList: ["{origin}"]' in text
    # The Origin literal cannot follow the environment, so a changed DEEPWIKI_WEB_PORT must fail here, not silently.
    assert re.findall(r"http://127\.0\.0\.1:(\d+)", re.sub(r"#.*", "", text)) == [str(web_port)] * 2
    # Only the chat and code-map WebSockets and the health probe reach DeepWiki's API port.
    paths = re.findall(r"Path\(`([^`]+)`\)", routers["api"])
    assert paths == ["/health", "/ws/chat", "/ws/codemap"], paths
    assert "PathPrefix" not in routers["api"] and "HostRegexp" not in routers["api"]
    assert "usersFile: /run/deepwiki-proxy/users" in text
    assert "*" not in re.sub(r"#.*", "", text)


def _validate(base, env, password):
    result = subprocess.run(
        ["docker", "compose", "--profile", "dedicated-ollama", "--env-file", "/dev/null", "--project-directory", str(base),
         "-f", str(base / "compose.yaml"), "config", "--format", "json"],
        env=env, check=True, capture_output=True, text=True,
    )
    config = json.loads(result.stdout)
    services = config["services"]
    assert set(services) == {"deepwiki", "ollama", "proxy"}
    assert services["ollama"]["profiles"] == ["dedicated-ollama"]
    assert not services["deepwiki"].get("profiles")
    assert set(config["volumes"]) == {"deepwiki-data", "ollama-data"}
    assert not config.get("secrets")
    sources = json.loads((base / "sources.json").read_text())
    for name, service in services.items():
        assert re.search(r"@sha256:[a-f0-9]{64}$", service["image"])
        pinned_name = "traefik" if name == "proxy" else name
        assert service["image"] == sources["images"][pinned_name]["pinned"]
        assert service["read_only"] and service["init"]
        assert set(service["cap_drop"]) == {"ALL"}
        assert "no-new-privileges:true" in service["security_opt"]
        assert not service.get("privileged") and not service.get("devices")
        assert not service.get("gpus") and not service.get("build")
        for key in service.get("environment", {}):
            assert not re.search(r"API_KEY|ACCESS_TOKEN|SECRET|PASSWORD", key)
        for mount in service.get("volumes", []):
            if mount["type"] == "bind":
                assert mount["read_only"]
                if mount["target"] == "/run/deepwiki-proxy/users":
                    assert Path(mount["source"]) == password
                    assert not password.is_relative_to(base)
                else:
                    assert Path(mount["source"]).is_relative_to(base)
    assert not services["ollama"].get("ports")
    assert not services["deepwiki"].get("ports")
    assert services["ollama"]["cpus"] == 2
    assert services["ollama"]["environment"]["CUDA_VISIBLE_DEVICES"] == "-1"
    assert not services["ollama"].get("deploy")
    ports = services["proxy"]["ports"]
    assert len(ports) == 2 and all(p["host_ip"] == "127.0.0.1" for p in ports)
    assert services["proxy"]["user"] == "65534:65534"
    assert "--providers.file.filename=/etc/traefik/dynamic.yaml" in services["proxy"]["command"]
    assert {p["target"] for p in ports} == {3000, 8001}
    published = {p["target"]: int(p["published"]) for p in ports}
    _check_routes(base, published[3000])
    assert services["ollama"]["environment"]["OLLAMA_NO_CLOUD"] == "1"
    generator = json.loads((base / "config/generator.json").read_text())
    assert set(generator["providers"]) == {"ollama"}
    assert generator["default_provider"] == "ollama"
    provider = generator["providers"]["ollama"]
    assert provider["default_model"] == "qwen3:1.7b"
    assert provider["models"]["qwen3:1.7b"]["options"]["num_ctx"] == 32000
    embedder = json.loads((base / "config/embedder.json").read_text())
    assert embedder["embedder"]["client_class"] == "OllamaClient"
    assert embedder["embedder_ollama"]["model_kwargs"]["model"] == "nomic-embed-text:v1.5"
    gpu_result = subprocess.run(
        ["docker", "compose", "--profile", "dedicated-ollama", "--env-file", "/dev/null", "--project-directory", str(base),
         "-f", str(base / "compose.yaml"), "-f", str(base / "compose.no-publish.yaml"),
         "-f", str(base / "compose.gpu.yaml"), "config", "--format", "json"],
        env=env, check=True, capture_output=True, text=True,
    )
    gpu_services = json.loads(gpu_result.stdout)["services"]
    assert all(not s.get("ports") for s in gpu_services.values())
    assert not gpu_services["deepwiki"].get("deploy")
    ollama = gpu_services["ollama"]
    assert ollama["deploy"]["resources"]["reservations"]["devices"] == [
        {"driver": "nvidia", "device_ids": ["0"], "capabilities": ["gpu"]}
    ]
    assert "CUDA_VISIBLE_DEVICES" not in ollama["environment"]
    assert ollama["environment"]["OLLAMA_NO_CLOUD"] == "1"
    assert ollama["environment"]["OLLAMA_NUM_PARALLEL"] == "1"
    assert ollama["volumes"] == services["ollama"]["volumes"]
    cpu_result = subprocess.run(
        ["docker", "compose", "--profile", "dedicated-ollama", "--env-file", "/dev/null", "--project-directory", str(base),
         "-f", str(base / "compose.yaml"), "-f", str(base / "compose.no-publish.yaml"),
         "-f", str(base / "compose.cpu-homelab.yaml"), "config", "--format", "json"],
        env=env, check=True, capture_output=True, text=True,
    )
    cpu_services = json.loads(cpu_result.stdout)["services"]
    cpu_ollama = cpu_services["ollama"]
    assert cpu_ollama["cpuset"] == "18" and cpu_ollama["cpus"] == 1
    assert cpu_ollama["environment"]["CUDA_VISIBLE_DEVICES"] == "-1"
    assert not cpu_ollama.get("deploy") and not cpu_ollama.get("devices")
    assert all(not service.get("ports") for service in cpu_services.values())
    assert cpu_ollama["volumes"] == services["ollama"]["volumes"]
    root = password.parent.parent
    ledger = root / "ledger"
    snapshot = root / "snapshot"
    ledger.mkdir(mode=0o700)
    snapshot.mkdir(mode=0o700)
    key = root / "openai-key"
    key.write_text("synthetic-openai-key-not-valid\n")
    key.chmod(0o600)
    source_root = "/source/unset-f561ef3c740d24a423339a6d240d391ede24584f-3d704a112cb9"
    overlay_env = dict(env)
    overlay_env.update({
        "DEEPWIKI_OPENAI_ENABLED": "no",
        "DEEPWIKI_OPENAI_LEDGER_DIR": str(ledger),
        "DEEPWIKI_OPENAI_KEY_FILE": str(key),
        "DEEPWIKI_PRIVATE_SNAPSHOT_DIR": str(snapshot),
        "DEEPWIKI_PRIVATE_SOURCE_ROOT": source_root,
    })
    overlay = subprocess.run(
        ["docker", "compose", "--profile", "dedicated-ollama", "--env-file", "/dev/null", "--project-directory", str(base),
         "-f", str(base / "compose.yaml"), "-f", str(base / "compose.no-publish.yaml"),
         "-f", str(base / "compose.cpu-homelab.yaml"), "-f", str(base / "openai/compose.yaml"),
         "-f", str(base / "openai/compose.private.yaml"), "config", "--format", "json"],
        env=overlay_env, check=True, capture_output=True, text=True,
    )
    overlay_services = json.loads(overlay.stdout)["services"]
    indexer = overlay_services["deepwiki"]
    broker = overlay_services["openai-broker"]
    assert not indexer.get("ports") and not broker.get("ports")
    assert indexer["environment"]["DEEPWIKI_OPENAI_ROLE"] == "indexer"
    assert indexer["environment"]["DEEPWIKI_OPENAI_BROKER_URL"] == "http://openai-broker:8099"
    assert indexer["environment"]["DEEPWIKI_PRIVATE_SOURCE_ROOT"] == source_root
    assert broker["environment"]["DEEPWIKI_OPENAI_ROLE"] == "broker"
    assert broker["environment"]["DEEPWIKI_OPENAI_PROFILE"] == "private"
    indexer_targets = {mount["target"] for mount in indexer.get("volumes", [])}
    broker_targets = {mount["target"] for mount in broker.get("volumes", [])}
    assert "/run/deepwiki-openai-key/api-key" not in indexer_targets
    assert "/run/deepwiki-openai-key/api-key" in broker_targets
    key_mount = next(mount for mount in broker["volumes"] if mount["target"] == "/run/deepwiki-openai-key/api-key")
    assert key_mount["read_only"] and Path(key_mount["source"]) == key
    assert "deepwiki-openai" in broker["networks"]
    assert "deepwiki-private" not in broker["networks"]
    assert "deepwiki-openai" in indexer["networks"] and "deepwiki-private" in indexer["networks"]
    print("Passed: pinned web/API, optional CPU-only and GPU0 Ollama, no-publication override, local-model config and isolated state")
    print("No images pulled, containers started, inference run or existing endpoint contacted")


if __name__ == "__main__":
    main()
