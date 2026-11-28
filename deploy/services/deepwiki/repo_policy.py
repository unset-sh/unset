"""Allow only GitHub repositories, plus the one reviewed local snapshot."""

import os
import re

_GITHUB = re.compile(r"https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)\Z")
_LOOPBACK_ORIGIN = re.compile(r"http://127\.0\.0\.1:([0-9]{1,5})\Z")


class PolicyError(ValueError):
    """Fixed refusal text. It does not echo the rejected target."""


def loopback_origin():
    """Return the configured browser origin, or empty when it is not loopback."""
    value = os.environ.get("DEEPWIKI_CORS_ORIGIN", "")
    match = _LOOPBACK_ORIGIN.fullmatch(value)
    if match is None:
        return ""
    port = int(match.group(1))
    if not 1 <= port <= 65535:
        return ""
    return value


def allow_target(value):
    """Accept https://github.com/<owner>/<repo> or the exact approved snapshot root."""
    if not isinstance(value, str) or not value or "\x00" in value or "\\" in value or ".." in value.split("/"):
        raise PolicyError("Repository target is not allowed")
    match = _GITHUB.fullmatch(value)
    if match is not None:
        owner, repo = match.group(1), match.group(2)
        if owner in {".", ".."} or repo in {".", ".."} or repo.endswith(".git"):
            raise PolicyError("Repository target is not allowed")
        return
    root = os.environ.get("DEEPWIKI_PRIVATE_SOURCE_ROOT", "")
    if (
        root
        and value == root
        and root.startswith("/")
        and os.path.normpath(root) == root
        and "\x00" not in root
    ):
        return
    raise PolicyError("Repository target is not allowed")


def install():
    """Patch the pinned process before it serves. Used inside the DeepWiki image."""
    _install_cors_guard()
    _install_repository_guard()


def _install_cors_guard():
    from fastapi.middleware.cors import CORSMiddleware

    if getattr(CORSMiddleware, "_unset_cors_guard", False):
        return
    original = CORSMiddleware.__init__

    def guarded(self, app, allow_origins=(), **kwargs):
        origins = list(allow_origins or ())
        if "*" in origins:
            origin = loopback_origin()
            origins = [origin] if origin else []
            kwargs["allow_credentials"] = bool(origin)
            kwargs["allow_origin_regex"] = None
        original(self, app, allow_origins=origins, **kwargs)

    CORSMiddleware.__init__ = guarded
    CORSMiddleware._unset_cors_guard = True


def _install_repository_guard():
    import api.repository as repository
    import api.routers.wiki as wiki
    from fastapi import Query
    from fastapi.responses import JSONResponse

    if not getattr(repository.Repo, "_unset_target_guard", False):
        original_init = repository.Repo.__init__

        def guarded_init(self, repo_url, repo_type=None, *args, **kwargs):
            allow_target(repo_url)
            original_init(self, repo_url, repo_type, *args, **kwargs)

        repository.Repo.__init__ = guarded_init
        repository.Repo._unset_target_guard = True

    original_local = None
    retained = []
    for route in list(wiki.router.routes):
        if getattr(route, "path", None) == "/local_repo/structure":
            original_local = route.endpoint
        else:
            retained.append(route)
    wiki.router.routes[:] = retained
    if original_local is None:
        raise RuntimeError("Pinned local repository route is missing")

    @wiki.router.get("/local_repo/structure")
    async def guarded_local_repo_structure(path: str = Query(None)):
        if path:
            try:
                allow_target(path)
            except PolicyError:
                return JSONResponse(status_code=400, content={"error": "Local path is not allowed"})
        return await original_local(path)
