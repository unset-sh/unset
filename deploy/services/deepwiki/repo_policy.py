"""Allow only GitHub repositories, plus the one reviewed local snapshot."""

import os
import re

_GITHUB = re.compile(r"https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)\Z")


class PolicyError(ValueError):
    """Fixed refusal text. It does not echo the rejected target."""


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
    _install_repository_guard()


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
