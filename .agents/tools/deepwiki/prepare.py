"""Prepare a committed Unset wiki proposal locally; never call a model or SSH."""
from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[3]
SERVICE = ROOT / '.agents/tools/deepwiki/service'
sys.path[:0] = [str(SERVICE / 'generation'), str(SERVICE / 'openai')]
from source_context import verify_snapshot, read_source
import snapshot
from plan import validate_plan

MAX_BUNDLE = 16 * 1024 * 1024
PLAN_PATH = '.agents/deepwiki/wiki.json'
ID = re.compile(r'[0-9a-f]{64}')


class Refused(RuntimeError):
    pass


def private_dir(path: Path, create=False):
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    details = path.lstat()
    if not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid() or details.st_mode & 0o077:
        raise Refused('Private preparation directory is unavailable or has unsafe permissions')


def private_read(path: Path, limit: int):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1 or info.st_size > limit:
            raise Refused('Prepared input is not a bounded private regular file')
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise Refused('Prepared input exceeds its bound')
    return raw


def state_root(root=ROOT):
    parent = root / '.agents/tools/.state'
    if parent.is_symlink() or not parent.is_dir():
        raise Refused('Tool state directory is unavailable')
    state = parent / 'deepwiki-generation'
    private_dir(state, create=True)
    return state


def scan_sources(directory: Path, root=ROOT):
    scanner = root / '.agents/tools/.runtime/trivy/trivy'
    with tempfile.TemporaryDirectory(prefix='wiki-secret-scan-') as cache:
        result = subprocess.run([str(scanner), 'fs', '--scanners', 'secret', '--skip-db-update',
            '--skip-check-update', '--offline-scan', '--quiet', '--format', 'json', '--cache-dir', cache,
            str(directory)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=90,
            env={'PATH': '/usr/bin:/bin:/opt/homebrew/bin', 'HOME': str(Path.home()),
                 'TRIVY_SKIP_VERSION_CHECK': 'true'})
    if result.returncode or len(result.stdout) > 4 * 1024 * 1024:
        raise Refused('Local secret scan did not complete; no source was uploaded')
    report = json.loads(result.stdout)
    if (type(report) is not dict or report.get('SchemaVersion') != 2
            or report.get('ArtifactType') != 'filesystem'
            or report.get('ArtifactName') != str(directory)
            or type(report.get('Results', [])) is not list):
        raise Refused('Local secret scan returned an unrecognized report')
    if any(item.get('Secrets') for item in report.get('Results', [])):
        raise Refused('Local secret scan found a possible credential; review it locally before preparing again')
    return {'scanner': 'trivy', 'secrets_found': 0, 'offline': True}


def load_prepared(prepared_id, root=ROOT):
    if not isinstance(prepared_id, str) or not ID.fullmatch(prepared_id):
        raise Refused('Prepared identity is invalid')
    directory = state_root(root) / prepared_id
    private_dir(directory)
    raw_manifest = private_read(directory / 'snapshot-manifest.json', 2_000_000)
    raw_plan = private_read(directory / 'plan.json', 512_000)
    if hashlib.sha256(raw_manifest + b'\0' + raw_plan).hexdigest() != prepared_id:
        raise Refused('Prepared inputs changed; create and review a new proposal')
    manifest = json.loads(raw_manifest)
    plan = json.loads(raw_plan)
    if manifest.get('repository') != 'unset-sh/unset' or manifest.get('schema') != 1:
        raise Refused('Prepared repository identity is invalid')
    verify_snapshot(directory / 'files', manifest['files'])
    compiled = validate_plan(plan, directory / 'files', manifest['files'])
    proof = json.loads(private_read(directory / 'proposal.json', 2_000_000))
    if proof.get('prepared_id') != prepared_id or proof.get('secret_scan') != {'scanner': 'trivy', 'secrets_found': 0, 'offline': True}:
        raise Refused('Preparation review record is invalid')
    return directory, manifest, compiled, raw_manifest, raw_plan, proof


def prepare(commit: str, root=ROOT):
    if not isinstance(commit, str) or not re.fullmatch('[0-9a-f]{40}', commit):
        raise Refused('Use the full 40-character committed source SHA')
    git = ['git', '-C', str(root)]
    if subprocess.check_output(git + ['rev-parse', '--verify', commit + '^{commit}'], text=True).strip() != commit:
        raise Refused('Source commit could not be verified')
    entry = subprocess.check_output(git + ['ls-tree', '-z', commit, '--', PLAN_PATH]).split(b'\0')[0]
    if not entry or entry.split(b' ', 1)[0] != b'100644':
        raise Refused('This commit needs a regular .agents/deepwiki/wiki.json page plan')
    raw_plan = subprocess.check_output(git + ['show', commit + ':' + PLAN_PATH])
    if not 0 < len(raw_plan) <= 512_000:
        raise Refused('Page plan exceeds its input bound')
    plan = json.loads(raw_plan)
    state = state_root(root)
    with tempfile.TemporaryDirectory(prefix='prepare-', dir=state) as temp:
        directory = Path(temp) / 'snapshot'
        with contextlib.redirect_stdout(io.StringIO()):
            snapshot.main([str(root), commit, str(directory)])
        # The legacy exporter supplies a one-off historical approval. This new proposal grants no spending.
        (directory / 'approval.json').unlink()
        (directory / 'plan.json').write_bytes(raw_plan)
        (directory / 'plan.json').chmod(0o400)
        raw_manifest = private_read(directory / 'snapshot-manifest.json', 2_000_000)
        manifest = json.loads(raw_manifest)
        if sum(item['bytes'] for item in manifest['files'].values()) > 10 * 1024 * 1024:
            raise Refused('Selected source exceeds the bounded transfer size; narrow the page plan scope')
        compiled = validate_plan(plan, directory / 'files', manifest['files'])
        scan = scan_sources(directory, root)
        prepared_id = hashlib.sha256(raw_manifest + b'\0' + raw_plan).hexdigest()
        used = {path for page in compiled['pages'] for path in page['files']}
        proof = {
            'prepared_id': prepared_id, 'repository': 'unset-sh/unset', 'commit': commit,
            'plan_sha256': hashlib.sha256(raw_plan).hexdigest(),
            'manifest_sha256': hashlib.sha256(raw_manifest).hexdigest(),
            'page_count': len(compiled['pages']), 'source_files': len(manifest['files']),
            'referenced_source_files': len(used), 'unreferenced_source_files': len(set(manifest['files']) - used),
            'excluded_files': len(manifest['excluded']), 'secret_scan': scan,
            'reservation_usd': format(len(compiled['pages']) * 327680 / 1_000_000, '.6f'),
            'provider': 'OpenAI', 'model': 'gpt-6.2-sol',
            'pages': [{'id': page['id'], 'title': page['title'], 'files': len(page['files'])} for page in compiled['pages']],
            'source_review': 'Review the selected and excluded manifest before authorizing source transfer and generation. A clean secret scan is not proof of absence.',
            'generation_started': False,
        }
        (directory / 'proposal.json').write_text(json.dumps(proof, indent=2) + '\n')
        (directory / 'proposal.json').chmod(0o400)
        destination = state / prepared_id
        if destination.exists() or destination.is_symlink():
            existing = load_prepared(prepared_id, root)[-1]
            if existing != proof:
                raise Refused('Existing proposal differs; it will not be replaced')
        else:
            directory.rename(destination)
    return proof


def bundle(prepared_id, budget_microusd, root=ROOT):
    import base64
    if type(budget_microusd) is not int or not 0 < budget_microusd <= 100_000_000:
        raise Refused('Supply an explicit task-authorized budget, at most US$100 per run')
    directory, manifest, compiled, raw_manifest, raw_plan, proof = load_prepared(prepared_id, root)
    if budget_microusd < len(compiled['pages']) * 327680:
        raise Refused('Budget is below the conservative reservation for this exact page plan')
    payload = {'operation': 'start', 'prepared_id': prepared_id,
               'manifest_b64': base64.b64encode(raw_manifest).decode(),
               'plan_b64': base64.b64encode(raw_plan).decode(),
               'files': {path: base64.b64encode(read_source(directory / 'files', path, manifest['files']).encode('utf-8')).decode()
                         for path in manifest['files']},
               'budget_microusd': budget_microusd}
    raw = json.dumps(payload, separators=(',', ':')).encode()
    if len(raw) > MAX_BUNDLE:
        raise Refused('Prepared transfer exceeds its local bound')
    return payload


def main():
    try:
        if len(sys.argv) == 3 and sys.argv[1] == 'prepare':
            result = prepare(sys.argv[2])
        elif len(sys.argv) == 4 and sys.argv[1] == 'bundle':
            result = bundle(sys.argv[2], int(sys.argv[3]))
        else:
            raise Refused('Use prepare COMMIT or bundle PREPARED_ID BUDGET_MICROUSD')
        print(json.dumps(result, separators=(',', ':')))
    except Refused as error:
        print(json.dumps({'error': str(error)}))
        raise SystemExit(1) from None
    except Exception:
        print(json.dumps({'error': 'Preparation failed; inspect local inputs and prerequisites without uploading source'}))
        raise SystemExit(1) from None


if __name__ == '__main__':
    main()
