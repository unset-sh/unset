#!/usr/bin/env python3
"""Validate this Compose definition with synthetic settings; never contact a daemon."""
import json
import os
from pathlib import Path
import re
import subprocess


def main():
    base = Path(__file__).resolve().parent
    env = {
        "PATH": os.environ["PATH"],
        "DEEPWIKI_COMPOSE_PROJECT_NAME": "unset-deepwiki-validation",
        "DEEPWIKI_WEB_PORT": "13010",
        "DEEPWIKI_API_PORT": "18001",
        "DEEPWIKI_OLLAMA_URL": "http://ollama:11434",
    }
    result = subprocess.run(
        ["docker", "compose", "--profile", "dedicated-ollama", "--env-file", "/dev/null", "--project-directory", str(base),
         "-f", str(base / "compose.yaml"), "config", "--format", "json"],
        env=env, check=True, capture_output=True, text=True,
    )
    config = json.loads(result.stdout)
    services = config["services"]
    assert set(services) == {"deepwiki", "ollama"}
    assert services["ollama"]["profiles"] == ["dedicated-ollama"]
    assert not services["deepwiki"].get("profiles")
    assert set(config["volumes"]) == {"deepwiki-data", "ollama-data"}
    assert not config.get("secrets")
    sources = json.loads((base / "sources.json").read_text())
    for name, service in services.items():
        assert re.search(r"@sha256:[a-f0-9]{64}$", service["image"])
        assert service["image"] == sources["images"][name]["pinned"]
        assert service["read_only"] and service["init"]
        assert set(service["cap_drop"]) == {"ALL"}
        assert "no-new-privileges:true" in service["security_opt"]
        assert not service.get("privileged") and not service.get("devices")
        assert not service.get("gpus") and not service.get("build")
        for key in service.get("environment", {}):
            assert not re.search(r"API_KEY|ACCESS_TOKEN|SECRET|PASSWORD", key)
        for mount in service.get("volumes", []):
            if mount["type"] == "bind":
                assert Path(mount["source"]).is_relative_to(base)
                assert mount["read_only"]
    assert not services["ollama"].get("ports")
    assert services["ollama"]["cpus"] == 2
    assert services["ollama"]["environment"]["CUDA_VISIBLE_DEVICES"] == "-1"
    assert not services["ollama"].get("deploy")
    ports = services["deepwiki"]["ports"]
    assert len(ports) == 2 and all(p["host_ip"] == "127.0.0.1" for p in ports)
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
    print("Passed: pinned web/API, optional CPU-only and GPU0 Ollama, no-publication override, local-model config and isolated state")
    print("No images pulled, containers started, inference run or existing endpoint contacted")


if __name__ == "__main__":
    main()
