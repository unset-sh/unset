#!/usr/bin/env python3
"""Prepare one new Langfuse stack; never start Docker or display secret values."""

import argparse
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
from urllib.parse import urlsplit


class Refused(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refused(message)


def validate_options(args):
    target = Path(args.directory)
    require(target.is_absolute(), "The destination must be an absolute path.")
    require(not re.search(r"[\s$#'\"`\\]", str(target)), "Use a simple destination path without shell/env syntax.")
    require(".." not in target.parts, "Parent traversal is not allowed.")
    for path in [target, *target.parents]:
        require(not path.is_symlink(), "Destination paths must not contain symlinks.")
    service = Path(__file__).resolve().parent
    require(not target.is_relative_to(service), "Keep deployment secrets outside the service directory.")
    repository = next((parent for parent in service.parents if (parent / ".git").exists()), None)
    if repository:
        require(not target.is_relative_to(repository), "Keep deployment secrets outside the repository.")
    require(re.fullmatch(r"[a-z][a-z0-9_-]{2,59}", args.project), "Use a distinct lowercase Compose project name.")
    require(re.fullmatch(r"[^\s=@]+@[^\s=@]+\.[^\s=@]+", args.owner_email), "Supply a valid owner email address.")
    for origin in [args.web_origin, args.s3_origin]:
        parsed = urlsplit(origin)
        require(parsed.scheme in {"http", "https"} and parsed.hostname, "Origins must be HTTP(S) URLs.")
        require(not parsed.username and not parsed.password and not parsed.query and not parsed.fragment, "Origins must not contain credentials, queries or fragments.")
        require(parsed.path in {"", "/"} and not re.search(r"[\s$#'\"`\\]", origin), "Origins must be plain origins without paths or env syntax.")
        require(parsed.scheme == "https" or parsed.hostname in {"127.0.0.1", "localhost", "::1"}, "HTTP is allowed only for loopback origins.")
        try:
            parsed.port
        except ValueError:
            raise Refused("An origin contains an invalid port.") from None
    return target


def docker_preflight(args, target):
    require(not target.exists(), "The destination already exists; it will not be reused or overwritten.")
    parent = target.parent
    require(parent.is_dir(), "Create the destination's parent directory explicitly first.")
    info = parent.stat()
    require(info.st_uid == os.geteuid() and not info.st_mode & 0o022, "The parent must be owned by this operator and not writable by other users.")
    require(shutil.disk_usage(parent).free >= 100 * 1024**3, "At least 100 GiB free storage is required.")
    docker = shutil.which("docker")
    require(docker, "Docker CLI is required.")
    env = {key: os.environ[key] for key in ["PATH", "HOME", "DOCKER_CONFIG"] if key in os.environ}

    def run(*arguments):
        result = subprocess.run([docker, *arguments], env=env, capture_output=True, text=True, timeout=30)
        require(result.returncode == 0, "A Docker preflight query failed; inspect the selected local engine separately.")
        return result.stdout.strip()

    context = run("context", "show")
    endpoint = run("context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}")
    require(endpoint.startswith("unix://"), "Provision on the selected host using its local Unix-socket Docker context.")
    command = ["--context", context]
    details = json.loads(run(*command, "info", "--format", '{{json .}}'))
    require(details["OSType"] == "linux" and details["Architecture"] in {"x86_64", "amd64", "aarch64", "arm64"}, "A supported Linux amd64/arm64 Docker engine is required.")
    require(details["NCPU"] >= 4 and details["MemTotal"] >= 15 * 1024**3, "The engine needs at least 4 CPUs and nominally 16 GiB RAM.")
    version = run(*command, "compose", "version", "--short").lstrip("v").split(".")
    require(tuple(int(part) for part in version[:2]) >= (2, 30), "Docker Compose 2.30+ is required.")
    for resource, label in [("ps", "containers"), ("volume", "volumes"), ("network", "networks")]:
        listing = ["ps", "-a"] if resource == "ps" else [resource, "ls"]
        require(not run(*command, *listing, "--filter", "label=com.docker.compose.project=" + args.project, "--format", "{{.ID}}" if resource == "ps" else "{{.Name}}"), "The selected project already has " + label + ".")
        require(not run(*command, *listing, "--filter", "name=" + args.project, "--format", "{{.ID}}" if resource == "ps" else "{{.Name}}"), "An existing resource name collides with the selected project.")


def redis_config(password):
    return "bind 0.0.0.0\nprotected-mode yes\nport 6379\nrequirepass " + password + "\nappendonly yes\nmaxmemory 512mb\nmaxmemory-policy noeviction\ndir /data\n"


def make_files(args, target, token_hex):
    # Hex also avoids the pinned ClickHouse migration script's raw URL assembly.
    values = {name: token_hex(32) for name in ["postgres-root-password", "database-password", "minio-root-password", "minio-app-secret-key", "clickhouse", "redis", "salt", "encryption", "session", "owner-password", "project-secret"]}
    values["minio-root-user"] = "lf-root-" + token_hex(6)
    values["minio-app-access-key"] = "lf-app-" + token_hex(6)
    app = {
        "DATABASE_URL": "postgresql://langfuse:" + values["database-password"] + "@langfuse-postgres:5432/langfuse",
        "SHADOW_DATABASE_URL": "postgresql://langfuse:" + values["database-password"] + "@langfuse-postgres:5432/langfuse_shadow",
        "SALT": values["salt"], "ENCRYPTION_KEY": values["encryption"],
        "CLICKHOUSE_PASSWORD": values["clickhouse"], "REDIS_AUTH": values["redis"],
    }
    for kind in ["EVENT", "MEDIA"]:
        app["LANGFUSE_S3_" + kind + "_UPLOAD_ACCESS_KEY_ID"] = values["minio-app-access-key"]
        app["LANGFUSE_S3_" + kind + "_UPLOAD_SECRET_ACCESS_KEY"] = values["minio-app-secret-key"]
    web = {"NEXTAUTH_SECRET": values["session"], "LANGFUSE_INIT_ORG_ID": "unset-homelab", "LANGFUSE_INIT_ORG_NAME": "Unset homelab", "LANGFUSE_INIT_PROJECT_ID": "unset-homelab", "LANGFUSE_INIT_PROJECT_NAME": "Unset homelab", "LANGFUSE_INIT_PROJECT_PUBLIC_KEY": "pk-lf-" + token_hex(16), "LANGFUSE_INIT_PROJECT_SECRET_KEY": "sk-lf-" + values["project-secret"], "LANGFUSE_INIT_USER_EMAIL": args.owner_email, "LANGFUSE_INIT_USER_NAME": "Alex", "LANGFUSE_INIT_USER_PASSWORD": values["owner-password"]}

    def env_file(items):
        return "".join(key + "=" + value + "\n" for key, value in items.items())

    files = {"secrets/" + key: (values[key] + "\n", 0o444) for key in ["postgres-root-password", "database-password", "minio-root-user", "minio-root-password", "minio-app-access-key", "minio-app-secret-key"]}
    files.update({"secrets/app.env": (env_file(app), 0o600), "secrets/web.env": (env_file(web), 0o600), "secrets/clickhouse.env": ("CLICKHOUSE_PASSWORD=" + values["clickhouse"] + "\n", 0o600), "secrets/redis.env": ("REDIS_AUTH=" + values["redis"] + "\n", 0o600), "secrets/redis.conf": (redis_config(values["redis"]), 0o444)})
    files["settings.env"] = (env_file({"LANGFUSE_COMPOSE_PROJECT_NAME": args.project, "LANGFUSE_SECRETS_DIR": str(target / "secrets"), "LANGFUSE_PUBLIC_ORIGIN": args.web_origin.rstrip("/"), "LANGFUSE_S3_PUBLIC_ORIGIN": args.s3_origin.rstrip("/")}), 0o600)
    files["provisioning.json"] = (json.dumps({"schema_version": 1, "project": args.project, "purpose": "new-langfuse-stack"}) + "\n", 0o600)
    return files


def write_new_files(target, files):
    target.mkdir(mode=0o700)  # Exclusive; even an empty existing directory is refused.
    (target / "secrets").mkdir(mode=0o700)
    for relative, (content, mode) in files.items():
        descriptor = os.open(target / relative, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "w") as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
            os.fchmod(output.fileno(), mode)


def check_prepared(target, project):
    require(target.is_dir(), "Prepared directory is missing.")
    for directory in [target, target / "secrets"]:
        require(not directory.is_symlink() and stat.S_IMODE(directory.stat().st_mode) == 0o700 and directory.stat().st_uid == os.geteuid(), "Prepared directories must be operator-owned with mode 0700.")

    def read(relative, private=False):
        path = target / relative
        require(path.is_file() and not path.is_symlink(), "A required regular file is missing.")
        status = path.stat()
        require(status.st_uid == os.geteuid() and not status.st_mode & (0o077 if private else 0o022), "A prepared file has unsafe ownership or permissions.")
        return path.read_text()

    marker = json.loads(read("provisioning.json", True))
    require(marker == {"schema_version": 1, "project": project, "purpose": "new-langfuse-stack"}, "Prepared stack metadata does not match this project.")

    def env(relative):
        lines = read("secrets/" + relative, True).splitlines()
        require(all("=" in line and not line.startswith("#") for line in lines), "Environment files must contain only raw KEY=value entries.")
        result = dict(line.split("=", 1) for line in lines)
        require(len(result) == len(lines), "Duplicate environment keys are not allowed.")
        return result

    app, web, clickhouse, redis = (env(name) for name in ["app.env", "web.env", "clickhouse.env", "redis.env"])
    for key in ["CLICKHOUSE_PASSWORD", "REDIS_AUTH", "ENCRYPTION_KEY", "SALT"]:
        require(re.fullmatch(r"[0-9a-f]{64}", app.get(key, "")), "Application credentials must use the prepared 64-character hex format.")
    require(clickhouse == {"CLICKHOUSE_PASSWORD": app["CLICKHOUSE_PASSWORD"]} and redis == {"REDIS_AUTH": app["REDIS_AUTH"]}, "Database/cache credentials are inconsistent.")
    require(read("secrets/redis.conf") == redis_config(app["REDIS_AUTH"]), "Redis configuration does not match its client credential.")
    for name in ["postgres-root-password", "database-password", "minio-root-password", "minio-app-secret-key"]:
        require(re.fullmatch(r"[0-9a-f]{64}\n", read("secrets/" + name)), "A service password is missing or malformed.")
    database_password = read("secrets/database-password").strip()
    for key, database in [("DATABASE_URL", "langfuse"), ("SHADOW_DATABASE_URL", "langfuse_shadow")]:
        require(app.get(key) == "postgresql://langfuse:" + database_password + "@langfuse-postgres:5432/" + database, "Database connection values are inconsistent.")
    app_key, app_secret = (read("secrets/" + name).strip() for name in ["minio-app-access-key", "minio-app-secret-key"])
    require(app_key != read("secrets/minio-root-user").strip(), "MinIO root and application identities must differ.")
    for kind in ["EVENT", "MEDIA"]:
        require(app.get("LANGFUSE_S3_" + kind + "_UPLOAD_ACCESS_KEY_ID") == app_key and app.get("LANGFUSE_S3_" + kind + "_UPLOAD_SECRET_ACCESS_KEY") == app_secret, "Object-storage credentials are inconsistent.")
    require(re.fullmatch(r"[0-9a-f]{64}", web.get("NEXTAUTH_SECRET", "")), "The session secret is missing or malformed.")
    require(all(not key.startswith("AWS_") for key in app), "Unrelated AWS credentials must not be forwarded.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["preflight", "create", "check"])
    parser.add_argument("--directory", required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--owner-email", default="langfuse@mx.v2e.sh")
    parser.add_argument("--web-origin", default="http://127.0.0.1:13000")
    parser.add_argument("--s3-origin", default="http://127.0.0.1:19090")
    args = parser.parse_args()
    try:
        target = validate_options(args)
        if args.action == "check":
            check_prepared(target, args.project)
        else:
            docker_preflight(args, target)
            if args.action == "create":
                write_new_files(target, make_files(args, target, secrets.token_hex))
                check_prepared(target, args.project)
        print("Langfuse " + args.action + " passed; no secret values displayed and no containers started.")
    except (Refused, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        # Unknown/library exceptions may contain values, so emit only controlled messages.
        message = str(error) if isinstance(error, Refused) else "An operation failed; no values displayed. Any partial directory is retained for owner inspection."
        parser.exit(1, "Refused: " + message + "\n")


if __name__ == "__main__":
    main()
