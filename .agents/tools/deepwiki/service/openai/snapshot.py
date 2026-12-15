"""Export selected regular Git blobs at an exact commit; never execute repository code."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

from source_context import MAX_CONTEXT_BYTES, SourceError, safe_relative

ROOT_FILES = {'README.md', 'AGENTS.md', 'package.json', 'bunfig.toml', 'tsconfig.json', 'compose.yaml', '.dockerignore'}
EXTENSIONS = {'.ts', '.tsx', '.js', '.mjs', '.cjs', '.svelte', '.css', '.json', '.md', '.yaml', '.yml', '.toml', '.sql', '.sh'}


def selected(path):
    try:
        p = safe_relative(path)
    except SourceError:
        return False
    if any(part in {'site', 'gallery', 'expected', 'assets', 'fonts', 'static', 'generated', 'vendor'} for part in p.parts):
        return False
    if path.startswith(('apps/web/src/lib/components/ui/', '.agents/tools/deepwiki/service/', '.agents/tools/langfuse/service/')):
        return False
    if p.name in {'bun.lock', 'source.json', 'sources.json', 'validation.json', 'package-lock.json', 'pnpm-lock.yaml'}:
        return False
    if path in ROOT_FILES:
        return True
    roots = ('apps/api/', 'apps/web/', 'packages/authz/', 'packages/card-grid/', 'packages/db/', 'packages/lexicons/',
             'packages/brand/', 'packages/rendering/', 'packages/server-kit/', 'docs/', 'deploy/')
    return path.startswith(roots) and (p.suffix in EXTENSIONS or p.name in {'Dockerfile', 'Dockerfile.dockerignore', '.dockerignore'}
                                      or path == 'packages/authz/model/fga.mod'
                                      or (path.startswith('packages/authz/model/') and p.suffix == '.fga'))


def materialize(records, read_blob, commit, output):
    """records are (mode, blob SHA, relative path); tests use an in-memory blob reader."""
    if not re.fullmatch('[0-9a-f]{40}', commit):
        raise SourceError('An exact committed source revision is required')
    output = Path(output)
    output.mkdir(mode=0o700, parents=False, exist_ok=False)
    files_root = output / 'files'
    files_root.mkdir(mode=0o700)
    entries, excluded = {}, {}
    for mode, blob, path in sorted(records, key=lambda x: x[2]):
        if mode not in {'100644', '100755'} or not selected(path):
            excluded[path] = 'path or non-regular Git entry excluded'
            continue
        data = read_blob(blob)
        if not data or len(data) > MAX_CONTEXT_BYTES or b'\x00' in data or data.startswith(b'version https://git-lfs.github.com/spec/'):
            excluded[path] = 'empty, binary, LFS pointer or oversized file'
            continue
        try:
            data.decode('utf-8')
        except UnicodeError:
            excluded[path] = 'non-UTF8 file'
            continue
        actual = hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest()
        if actual != blob:
            raise SourceError('Git blob identity failed')
        target = files_root / path
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        target.write_bytes(data)
        target.chmod(0o400)
        entries[path] = {'bytes': len(data), 'git_blob': blob, 'sha256': hashlib.sha256(data).hexdigest()}
    if not entries:
        raise SourceError('No eligible source files')
    manifest = {'schema': 1, 'repository': 'unset-sh/unset', 'commit': commit, 'files': entries, 'excluded': excluded}
    raw = (json.dumps(manifest, sort_keys=True, indent=2) + '\n').encode()
    digest = hashlib.sha256(raw).hexdigest()
    manifest_path = output / 'snapshot-manifest.json'
    manifest_path.write_bytes(raw)
    manifest_path.chmod(0o400)
    approval = {'schema': 1, 'repository': 'unset-sh/unset', 'commit': commit, 'manifest_sha256': digest,
                'budget_microusd': 10_000_000, 'max_attempts': 15,
                'source_root': '/source/unset-' + commit + '-' + digest[:12],
                'source_origin': 'https://github.com/unset-sh/unset',
                'run_id': 'unset-private-' + commit + '-' + digest}
    approval_path = output / 'approval.json'
    approval_path.write_text(json.dumps(approval, indent=2) + '\n')
    approval_path.chmod(0o400)
    return {'commit': commit, 'manifest_sha256': digest, 'files': len(entries), 'excluded_files': len(excluded),
            'bytes': sum(v['bytes'] for v in entries.values()), 'source_root': approval['source_root']}


def main(args):
    if len(args) != 3:
        raise SystemExit('Usage: snapshot.py REPOSITORY EXACT_COMMIT NEW_OUTPUT_DIRECTORY')
    repository, commit, output = args
    if not re.fullmatch('[0-9a-f]{40}', commit):
        raise SourceError('Use a full commit SHA, not a branch or worktree')
    command = ['git', '-C', repository]
    verified = subprocess.check_output(command + ['rev-parse', '--verify', commit + '^{commit}'], text=True).strip()
    if verified != commit:
        raise SourceError('Committed source identity did not match')
    raw = subprocess.check_output(command + ['ls-tree', '-rz', '--full-tree', commit])
    records = []
    for record in raw.split(b'\0'):
        if not record:
            continue
        header, path = record.split(b'\t', 1)
        mode, kind, blob = header.decode().split(' ')
        records.append((mode, blob, path.decode('utf-8')))
    result = materialize(records, lambda blob: subprocess.check_output(command + ['cat-file', 'blob', blob]), commit, output)
    print(json.dumps(result))


if __name__ == '__main__': main(sys.argv[1:])
