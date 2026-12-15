"""Fixed SSH JSON controller for isolated, explicitly budgeted wiki generations.

This process never reads credentials, executes source files, retries a worker, or
changes the existing DeepWiki/Ollama containers. Paths and Docker policy are code,
not request options. Installation and each paid start require their own authority.
"""
from __future__ import annotations

import base64
import binascii
from contextlib import contextmanager
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / 'openai')]
from plan import PlanError, validate_plan
from snapshot import selected
from source_context import MAX_CONTEXT_BYTES, SourceError, verify_snapshot

RUNS = Path('/srv/deepwiki-generation/runs')
CODE = Path('/opt/unset-agent-services/deepwiki')
KEY = Path('/srv/deepwiki-private/openai-api-key')
IMAGE = 'ghcr.io/asyncfuncai/deepwiki-open:sha-9c28366@sha256:d16868c1c4dc17b471128afc2275318a6a806c73fc204927d75c51ee67c03582'
NETWORK = 'unset-deepwiki-homelab_deepwiki-private'
MAIN = 'unset-deepwiki-homelab-deepwiki-1'
VOLUME = 'unset-deepwiki-homelab_deepwiki-data'
VOLUME_ROOT = Path('/var/lib/docker/volumes') / VOLUME / '_data'
OWNER_LABEL = 'sh.unset.deepwiki-generation'
OWNER = 'v1'
MAX_REQUEST = 16 * 1024 * 1024
MAX_RESULT = 2 * 1024 * 1024
MAX_SOURCE = 10 * 1024 * 1024
RESERVATION = 327680
TMPFS = {'/tmp': 'rw,nosuid,nodev,size=256m',
         '/run/deepwiki-openai-key': 'rw,noexec,nosuid,nodev,size=1m,mode=0700'}
ERROR_CODES = {'input_validation_failed', 'pricing_review_failed', 'source_context_failed',
               'worker_initialization_failed', 'provider_request_failed', 'page_validation_failed',
               'result_validation_failed', 'result_write_failed', 'cancelled'}
ID = re.compile(r'[0-9a-f]{64}')
COMMIT = re.compile(r'[0-9a-f]{40}')
RUN_ID = re.compile(r'wiki-[0-9a-f]{64}')
CONTAINER_ID = re.compile(r'[0-9a-f]{64}')
TERMINAL = {'completed', 'failed', 'cancelled', 'interrupted', 'launch_failed'}


class Refused(RuntimeError):
    """Only curated diagnostics may cross the SSH boundary."""


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def object_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Refused('Duplicate JSON fields are not permitted')
        result[key] = value
    return result


def parse(raw):
    try:
        return json.loads(raw, object_pairs_hook=object_pairs,
                          parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
    except (UnicodeError, ValueError, RecursionError):
        raise Refused('Input is not bounded, unambiguous JSON') from None


def shape(value, keys):
    if type(value) is not dict or set(value) != set(keys):
        raise Refused('Request has missing or unsupported fields')


def private_dir(path, create=False):
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise Refused('Private run directory is unavailable or unsafe')


def regular_read(path, limit, private=True):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
                or info.st_size > limit or (private and info.st_mode & 0o077)):
            raise Refused('Run file is not a bounded private regular file')
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise Refused('Run file exceeds its bound')
    return raw


def write_exclusive(path, raw, mode=0o400):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def private_parents(base, parts):
    current = base
    for part in parts:
        current = current / part
        private_dir(current, create=True)


def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False) + '\n').encode()


def atomic_state(path, value):
    fd, temporary = tempfile.mkstemp(prefix='.controller-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(encoded(value))
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o400)
        os.replace(temporary, path)
        sync_directory(path.parent)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def decode(value, limit):
    if type(value) is not str or len(value) > ((limit + 2) // 3) * 4:
        raise Refused('Encoded input exceeds its bound')
    try:
        raw = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        raise Refused('Encoded input is invalid') from None
    if not raw or len(raw) > limit or base64.b64encode(raw).decode() != value:
        raise Refused('Encoded input is empty, oversized or noncanonical')
    return raw


def validate_payload(request):
    shape(request, ('operation', 'prepared_id', 'manifest_b64', 'plan_b64', 'files', 'budget_microusd'))
    prepared = request['prepared_id']
    if type(prepared) is not str or not ID.fullmatch(prepared):
        raise Refused('Prepared identity is invalid')
    budget = request['budget_microusd']
    if type(budget) is not int or not 0 < budget <= 100_000_000:
        raise Refused('An explicit integer budget of at most US$100 is required')
    manifest_raw = decode(request['manifest_b64'], 2_000_000)
    plan_raw = decode(request['plan_b64'], 512_000)
    if sha(manifest_raw + b'\0' + plan_raw) != prepared:
        raise Refused('Prepared source and plan identity differs')
    manifest, plan = parse(manifest_raw), parse(plan_raw)
    shape(manifest, ('schema', 'repository', 'commit', 'files', 'excluded'))
    if (type(manifest['schema']) is not int or manifest['schema'] != 1
            or manifest['repository'] != 'unset-sh/unset'
            or type(manifest['commit']) is not str or not COMMIT.fullmatch(manifest['commit'])):
        raise Refused('Only an exact committed Unset snapshot is supported')
    entries, files = manifest['files'], request['files']
    if type(entries) is not dict or not 1 <= len(entries) <= 4000 or type(files) is not dict or set(entries) != set(files):
        raise Refused('Source file inventory differs from its manifest')
    if type(manifest['excluded']) is not dict or len(manifest['excluded']) > 100_000:
        raise Refused('Snapshot exclusion inventory is invalid')
    blobs, total = {}, 0
    for path, entry in entries.items():
        if type(path) is not str or len(path) > 1024 or not selected(path):
            raise Refused('Source path is excluded')
        shape(entry, ('bytes', 'git_blob', 'sha256'))
        if (type(entry['bytes']) is not int or not 0 < entry['bytes'] <= MAX_CONTEXT_BYTES
                or type(entry['git_blob']) is not str or not COMMIT.fullmatch(entry['git_blob'])
                or type(entry['sha256']) is not str or not ID.fullmatch(entry['sha256'])):
            raise Refused('Source manifest entry is invalid')
        raw = decode(files[path], MAX_CONTEXT_BYTES)
        total += len(raw)
        if total > MAX_SOURCE:
            raise Refused('Selected source exceeds its transfer bound')
        if (len(raw) != entry['bytes'] or sha(raw) != entry['sha256']
                or hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest() != entry['git_blob']):
            raise Refused('Source file differs from its immutable identity')
        try:
            text = raw.decode('utf-8')
        except UnicodeError:
            raise Refused('Source file is not UTF-8') from None
        if not text.strip() or '\x00' in text or raw.startswith(b'version https://git-lfs.github.com/spec/'):
            raise Refused('Source file is empty, binary or an LFS pointer')
        blobs[path] = raw
    return manifest_raw, plan_raw, manifest, plan, blobs


# Fixed fields deliberately exclude Config.Env and Docker logs.
INSPECT_FORMAT = ('{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Config.Image}},'
    '"labels":{{json .Config.Labels}},"state":{{json .State.Status}},"exit_code":{{json .State.ExitCode}},'
    '"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},'
    '"user":{{json .Config.User}},"entrypoint":{{json .Config.Entrypoint}},"command":{{json .Config.Cmd}},'
    '"mounts":{{json .Mounts}},"ports":{{json .NetworkSettings.Ports}},'
    '"networks":{{json .NetworkSettings.Networks}},"readonly":{{json .HostConfig.ReadonlyRootfs}},'
    '"privileged":{{json .HostConfig.Privileged}},"cap_add":{{json .HostConfig.CapAdd}},'
    '"cap_drop":{{json .HostConfig.CapDrop}},"security":{{json .HostConfig.SecurityOpt}},'
    '"memory":{{json .HostConfig.Memory}},"cpus":{{json .HostConfig.NanoCpus}},'
    '"pids":{{json .HostConfig.PidsLimit}},"devices":{{json .HostConfig.Devices}},'
    '"device_requests":{{json .HostConfig.DeviceRequests}},"restart":{{json .HostConfig.RestartPolicy.Name}},'
    '"tmpfs":{{json .HostConfig.Tmpfs}},"init":{{json .HostConfig.Init}}}')


class Docker:
    """Local Unix Docker only; the request cannot select a daemon or command."""
    def command(self, args, timeout=5):
        try:
            result = subprocess.run(['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock',
                '--config', '/opt/unset-agent-services/deepwiki/.docker-empty', *args],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                timeout=timeout, env={'PATH': '/usr/bin:/bin', 'HOME': '/root', 'LANG': 'C.UTF-8'})
        except (OSError, subprocess.TimeoutExpired):
            raise Refused('Docker operation is unavailable or its outcome is uncertain') from None
        if result.returncode or len(result.stdout) > 128_000:
            raise Refused('Docker operation did not complete safely')
        return result.stdout.decode('utf-8').strip()

    def inspect(self, name):
        return parse(self.command(['container', 'inspect', '--format', INSPECT_FORMAT, name]))

    def find(self, run_id):
        name = 'unset-' + run_id
        raw = self.command(['container', 'ls', '--all', '--no-trunc', '--filter', 'name=^/' + name + '$', '--format', '{{.ID}}'])
        if not raw:
            return None
        if not CONTAINER_ID.fullmatch(raw):
            raise Refused('Worker identity is ambiguous')
        return self.inspect(raw)

    def owned(self):
        raw = self.command(['container', 'ls', '--all', '--no-trunc', '--filter', 'label=' + OWNER_LABEL + '=' + OWNER,
                            '--filter', 'status=created', '--filter', 'status=running', '--filter', 'status=paused',
                            '--filter', 'status=restarting', '--filter', 'status=removing',
                            '--format', '{{.ID}}'])
        identities = raw.splitlines()
        if len(identities) > 1 or any(not CONTAINER_ID.fullmatch(value) for value in identities):
            raise Refused('Worker inventory is invalid')
        return [self.inspect(value) for value in identities]

    def volume(self):
        template = ('{"name":{{json .Name}},"driver":{{json .Driver}},"scope":{{json .Scope}},'
                    '"mountpoint":{{json .Mountpoint}},"options":{{json .Options}}}')
        return parse(self.command(['volume', 'inspect', '--format', template, VOLUME]))

    def create(self, run_id, directory, code):
        mounts = expected_mounts(directory, code)
        args = ['container', 'create', '--pull', 'never', '--name', 'unset-' + run_id,
            '--label', OWNER_LABEL + '=' + OWNER, '--label', OWNER_LABEL + '.run=' + run_id,
            '--network', NETWORK, '--restart', 'no', '--init', '--no-healthcheck', '--read-only',
            '--user', '0:0', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
            '--memory', '4g', '--cpus', '1', '--pids-limit', '256',
            '--log-driver', 'local', '--log-opt', 'max-size=1m', '--log-opt', 'max-file=1',
            '--env', 'PYTHONPATH=/app', '--env', 'PYTHONDONTWRITEBYTECODE=1',
            '--env', 'DEEPWIKI_OPENAI_PROFILE=public',
            '--entrypoint', '/opt/venv/bin/python']
        for target, options in TMPFS.items():
            args.extend(['--tmpfs', target + ':' + options])
        for target, (source, readonly) in mounts.items():
            args.extend(['--mount', f'type=bind,src={source},dst={target}' + (',readonly' if readonly else '')])
        raw = self.command(args + [IMAGE, '/opt/deepwiki-generation/generation/worker.py'], timeout=10)
        if not CONTAINER_ID.fullmatch(raw):
            raise Refused('Created worker identity is invalid')
        return raw

    def start(self, identity):
        self.command(['container', 'start', identity], timeout=8)

    def stop(self, identity):
        self.command(['container', 'stop', '--time', '10', identity], timeout=15)


def expected_mounts(directory, code):
    target = '/run/deepwiki-generation'
    mounts = {target: (str(directory), False),
              '/opt/deepwiki-generation/generation': (str(code / 'generation'), True),
              '/opt/deepwiki-generation/openai': (str(code / 'openai'), True),
              '/run/deepwiki-openai-key/api-key': (str(KEY), True)}
    for name in ('approval.json', 'snapshot-manifest.json', 'plan.json', 'files', 'controller.json'):
        mounts[target + '/' + name] = (str(directory / name), True)
    return mounts


def identity(info, run_id):
    if (type(info) is not dict or not CONTAINER_ID.fullmatch(info.get('id', ''))
            or info.get('name') != '/unset-' + run_id or info.get('image') != IMAGE
            or info.get('labels', {}).get(OWNER_LABEL) != OWNER
            or info.get('labels', {}).get(OWNER_LABEL + '.run') != run_id):
        raise Refused('Worker ownership or image identity could not be verified')


def verify_worker(info, run_id, directory, code):
    identity(info, run_id)
    if (info.get('user') != '0:0' or info.get('entrypoint') != ['/opt/venv/bin/python']
            or info.get('command') != ['/opt/deepwiki-generation/generation/worker.py']
            or info.get('readonly') is not True or info.get('privileged') is not False
            or info.get('cap_add') or {s.upper() for s in info.get('cap_drop', [])} != {'ALL'}
            or not any(s in {'no-new-privileges', 'no-new-privileges:true'} for s in info.get('security', []))
            or info.get('memory') != 4 * 1024**3 or info.get('cpus') != 1_000_000_000
            or info.get('pids') != 256 or info.get('devices') or info.get('device_requests')
            or info.get('init') is not True or info.get('tmpfs') != TMPFS
            or info.get('restart') not in {'no', ''}
            or set(info.get('networks', {})) != {NETWORK}
            or any(value for value in (info.get('ports') or {}).values())):
        raise Refused('Worker isolation differs from the fixed policy')
    actual = {}
    for mount in info.get('mounts', []):
        if mount.get('Type') == 'tmpfs' and mount.get('Destination') in TMPFS and mount.get('RW') is True:
            continue
        if mount.get('Type') != 'bind' or mount.get('Destination') in actual:
            raise Refused('Worker has an unexpected mount')
        actual[mount.get('Destination')] = (mount.get('Source'), not mount.get('RW'))
    if actual != expected_mounts(directory, code):
        raise Refused('Worker mounts differ from the fixed policy')


class Controller:
    def __init__(self, runs=RUNS, docker=None, code=CODE, volume_root=VOLUME_ROOT, trusted_ancestor=Path('/')):
        # Injection exists only for offline tests, never as a JSON or CLI option.
        self.runs, self.docker, self.code, self.volume_root = Path(runs), docker or Docker(), Path(code), Path(volume_root)
        self.trusted_ancestor = Path(trusted_ancestor)

    @contextmanager
    def locked(self):
        private_dir(self.runs.parent)
        private_dir(self.runs, create=True)
        fd = os.open(self.runs / '.controller.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1:
                raise Refused('Controller lock is unsafe')
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Refused('Another generation operation is in progress') from None
            yield
        finally:
            os.close(fd)

    def load(self, run_id):
        if type(run_id) is not str or not RUN_ID.fullmatch(run_id):
            raise Refused('Run identity is invalid')
        directory = self.runs / run_id
        try:
            private_dir(directory)
        except FileNotFoundError:
            raise Refused('Run does not exist; no generation was started') from None
        approval = parse(regular_read(directory / 'approval.json', 8192))
        manifest_raw = regular_read(directory / 'snapshot-manifest.json', 2_000_000)
        plan_raw = regular_read(directory / 'plan.json', 512_000)
        prepared = sha(manifest_raw + b'\0' + plan_raw)
        shape(approval, ('schema', 'repository', 'commit', 'manifest_sha256', 'plan_sha256',
                         'prepared_id', 'run_id', 'budget_microusd', 'max_attempts'))
        manifest, plan = parse(manifest_raw), parse(plan_raw)
        if (type(approval['schema']) is not int or approval['schema'] != 1 or approval['repository'] != 'unset-sh/unset'
                or approval['prepared_id'] != prepared or run_id != 'wiki-' + prepared
                or approval['run_id'] != run_id or approval['manifest_sha256'] != sha(manifest_raw)
                or approval['plan_sha256'] != sha(plan_raw) or approval['commit'] != manifest['commit']):
            raise Refused('Stored generation identity is invalid')
        verify_snapshot(directory / 'files', manifest['files'])
        compiled = validate_plan(plan, directory / 'files', manifest['files'])
        if (type(approval['budget_microusd']) is not int or not compiled['page_count'] * RESERVATION <= approval['budget_microusd'] <= 100_000_000
                or type(approval['max_attempts']) is not int or approval['max_attempts'] != compiled['page_count']):
            raise Refused('Stored generation budget differs from its plan')
        return directory, approval, compiled

    def prerequisites(self):
        main = self.docker.inspect(MAIN)
        if (main.get('name') != '/' + MAIN or main.get('image') != IMAGE
                or main.get('state') != 'running' or main.get('health') != 'healthy'
                or any(value for value in (main.get('ports') or {}).values())
                or set(main.get('networks', {})) != {NETWORK}):
            raise Refused('Existing private DeepWiki target could not be verified')
        address = main['networks'][NETWORK].get('IPAddress')
        try:
            ip = ipaddress.ip_address(address)
        except (TypeError, ValueError):
            raise Refused('Existing DeepWiki network identity is invalid') from None
        if ip.version != 4 or not ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_unspecified:
            raise Refused('Existing DeepWiki network must use a private IPv4 address')
        mounts = [mount for mount in main.get('mounts', []) if mount.get('Destination') == '/root/.adalflow']
        if len(mounts) != 1 or mounts[0].get('Type') != 'volume' or mounts[0].get('Name') != VOLUME or mounts[0].get('Source') != str(self.volume_root):
            raise Refused('Existing DeepWiki cache volume could not be verified')
        volume = self.docker.volume()
        if (volume.get('name') != VOLUME or volume.get('driver') != 'local' or volume.get('scope') != 'local'
                or volume.get('options') or volume.get('mountpoint') != str(self.volume_root)):
            raise Refused('Existing cache volume metadata differs from the allowlist')

    def start(self, request):
        manifest_raw, plan_raw, manifest, plan, blobs = validate_payload(request)
        run_id = 'wiki-' + request['prepared_id']
        directory = self.runs / run_id
        if directory.exists() or directory.is_symlink():
            _, approval, _ = self.load(run_id)
            if approval['budget_microusd'] != request['budget_microusd']:
                raise Refused('An existing run cannot change budget or be retried')
            return self.status(run_id)
        stage = Path(tempfile.mkdtemp(prefix='.stage-', dir=self.runs))
        try:
            files_root = stage / 'files'
            files_root.mkdir(mode=0o700)
            for path, raw in blobs.items():
                destination = files_root / path
                private_parents(files_root, Path(path).parts[:-1])
                write_exclusive(destination, raw)
            verify_snapshot(files_root, manifest['files'])
            compiled = validate_plan(plan, files_root, manifest['files'])
            if request['budget_microusd'] < compiled['page_count'] * RESERVATION:
                raise Refused('Budget is below the reservation for this exact page plan')
            self.prerequisites()
            for info in self.docker.owned():
                existing = (info.get('labels') or {}).get(OWNER_LABEL + '.run', '')
                if not RUN_ID.fullmatch(existing):
                    raise Refused('An unrecognized generation container requires operator review')
                identity(info, existing)
                if info.get('state') not in {'exited', 'dead'}:
                    raise Refused('Only one generation worker may be active')
            approval = {'schema': 1, 'repository': 'unset-sh/unset', 'commit': manifest['commit'],
                'manifest_sha256': sha(manifest_raw), 'plan_sha256': sha(plan_raw),
                'prepared_id': request['prepared_id'], 'run_id': run_id,
                'budget_microusd': request['budget_microusd'], 'max_attempts': compiled['page_count']}
            for name, raw in (('snapshot-manifest.json', manifest_raw), ('plan.json', plan_raw), ('approval.json', encoded(approval))):
                write_exclusive(stage / name, raw)
            write_exclusive(stage / 'controller.json', encoded({'state': 'starting', 'container_id': None, 'cancel_requested': False}))
            # The private parent and global lock exclude other controller writers.
            # Never replace an existing destination, including a dangling symlink.
            if directory.exists() or directory.is_symlink():
                raise Refused('Run identity was already reserved')
            stage.rename(directory)
            sync_directory(self.runs)
        finally:
            if stage.exists():
                shutil.rmtree(stage)
        state = {'state': 'starting', 'container_id': None, 'cancel_requested': False}
        try:
            identity_value = self.docker.create(run_id, directory, self.code)
            info = self.docker.inspect(identity_value)
            verify_worker(info, run_id, directory, self.code)
            state['container_id'] = identity_value
            atomic_state(directory / 'controller.json', state)
            self.docker.start(identity_value)
        except Refused:
            state['state'] = 'launch_failed'
            atomic_state(directory / 'controller.json', state)
            raise Refused('Worker launch failed or is uncertain; this run will not be retried') from None
        return {'run_id': run_id, 'state': 'starting', 'pages_done': 0, 'pages_total': compiled['page_count'],
                'budget_microusd': approval['budget_microusd'], 'generation_started': True}

    def status(self, run_id):
        directory, approval, compiled = self.load(run_id)
        control = parse(regular_read(directory / 'controller.json', 8192))
        info = self.docker.find(run_id)
        if info:
            verify_worker(info, run_id, directory, self.code)
            if control.get('container_id') not in {None, info['id']}:
                raise Refused('Worker container identity changed')
        active = info is not None and info.get('state') in {'created', 'running', 'restarting', 'paused'}
        status = {'state': 'starting' if active else 'interrupted', 'pages_done': 0,
                  'pages_total': compiled['page_count']}
        if (directory / 'status.json').exists() or (directory / 'status.json').is_symlink():
            observed = parse(regular_read(directory / 'status.json', 16384))
            if (type(observed) is not dict or observed.get('state') not in {'validating', 'running', 'completed', 'failed', 'cancelled'}
                    or type(observed.get('pages_done')) is not int or not 0 <= observed['pages_done'] <= compiled['page_count']
                    or type(observed.get('pages_total')) is not int
                    or (observed['pages_total'] != compiled['page_count'] and not (
                        observed['state'] in {'failed', 'cancelled'} and observed['pages_done'] == observed['pages_total'] == 0))):
                raise Refused('Worker progress is invalid')
            status.update({key: observed[key] for key in ('state', 'pages_done', 'pages_total')})
            status['pages_total'] = compiled['page_count']
            page_id = observed.get('current_page_id')
            if page_id is not None and page_id not in {page['id'] for page in compiled['pages']}:
                raise Refused('Worker progress references an unplanned page')
            if page_id is not None:
                status['current_page_id'] = page_id
            if status['state'] in {'failed', 'cancelled'}:
                error = observed.get('error')
                status['error'] = error if type(error) is str and error in ERROR_CODES else 'generation_failed'
            if 'attempts' in observed or 'reserved_microusd' in observed:
                attempts, reserved = observed.get('attempts'), observed.get('reserved_microusd')
                if (type(attempts) is not int or not 0 <= attempts <= compiled['page_count']
                        or type(reserved) is not int or reserved != attempts * RESERVATION
                        or reserved > approval['budget_microusd']):
                    raise Refused('Worker reservation summary differs from approval')
                status.update(attempts=attempts, reserved_microusd=reserved)
            if status['state'] == 'completed':
                if status['pages_done'] != compiled['page_count']:
                    raise Refused('Worker completion is incomplete')
                if active:
                    status['state'] = 'finalizing'
                elif not info or info.get('state') != 'exited' or info.get('exit_code') != 0:
                    status['state'] = 'interrupted'
                else:
                    raw = regular_read(directory / 'result.json', MAX_RESULT)
                    if observed.get('result_sha256') != sha(raw):
                        raise Refused('Worker result identity differs from completion')
                    cache = parse(raw)
                    from worker import validate_cache
                    validate_cache(cache, compiled, approval)
                    status.update(self.publish(directory, approval, raw))
            elif not active and status['state'] not in {'failed', 'cancelled'}:
                status['state'] = 'interrupted'
        elif control.get('state') == 'launch_failed':
            status['state'] = 'launch_failed'
        if control.get('cancel_requested') and status['state'] != 'completed':
            status['state'] = 'cancelling' if active else 'cancelled'
        return {'run_id': run_id, 'budget_microusd': approval['budget_microusd'], **status}

    def publish(self, directory, approval, raw):
        from worker import cache_filename
        self.prerequisites()
        # Every ancestor must be a real root-owned directory, with no writable
        # group/world boundary through which a volume path could be redirected.
        parents = [self.volume_root]
        while parents[-1] != self.trusted_ancestor:
            if parents[-1] == parents[-1].parent:
                raise Refused('Cache volume is outside its fixed trusted boundary')
            parents.append(parents[-1].parent)
        for path in reversed(parents):
            info = path.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise Refused('Cache volume filesystem path is unsafe')
        cache_root = self.volume_root / 'wikicache'
        info = cache_root.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise Refused('Cache directory is unsafe')
        name = cache_filename(approval)
        expected = 'deepwiki_cache_local_unset-sh_unset-' + approval['commit'] + '-' + approval['prepared_id'][:12] + '_en.json'
        if name != expected:
            raise Refused('Cache publication identity is invalid')
        destination = cache_root / name
        temporary = cache_root / ('.generation-' + approval['prepared_id'])
        try:
            # Exclusive temporary creation plus link(2) makes final publication
            # atomic and non-overwriting. No reader sees partly written JSON.
            write_exclusive(temporary, raw)
            try:
                os.link(temporary, destination, follow_symlinks=False)
            except FileExistsError:
                if regular_read(destination, MAX_RESULT) != raw:
                    raise Refused('An existing wiki cache will never be overwritten') from None
            finally:
                temporary.unlink()
            sync_directory(cache_root)
        except FileExistsError:
            raise Refused('Interrupted publication requires operator review; no cache was overwritten') from None
        publication = {'cache_filename': name, 'result_sha256': sha(raw), 'published': True,
            'wiki_path': '/unset-sh/unset-' + approval['commit'] + '-' + approval['prepared_id'][:12] + '?type=local&language=en'}
        atomic_state(directory / 'publication.json', publication)
        return publication

    def cancel(self, run_id):
        directory, _, _ = self.load(run_id)
        control = parse(regular_read(directory / 'controller.json', 8192))
        info = self.docker.find(run_id)
        if info:
            verify_worker(info, run_id, directory, self.code)
            if control.get('container_id') not in {None, info['id']}:
                raise Refused('Worker container identity changed')
        if not info or info.get('state') in {'exited', 'dead'}:
            return self.status(run_id)
        control['cancel_requested'] = True
        atomic_state(directory / 'controller.json', control)
        self.docker.stop(info['id'])
        return self.status(run_id)

    def result(self, run_id, page_id=None):
        status = self.status(run_id)
        directory, approval, compiled = self.load(run_id)
        planned = {page['id']: page for page in compiled['pages']}
        if page_id is not None and (type(page_id) is not str or page_id not in planned):
            raise Refused('Requested page is not in this generation plan')
        pages = {}
        if status['state'] == 'completed' and status.get('published'):
            cache = parse(regular_read(directory / 'result.json', MAX_RESULT))
            pages = cache['generated_pages']
        else:
            page_root = directory / 'pages'
            if page_root.exists() or page_root.is_symlink():
                private_dir(page_root)
                from worker import validate_page
                for identifier, page in planned.items():
                    path = page_root / (identifier + '.json')
                    if path.exists() or path.is_symlink():
                        generated = parse(regular_read(path, MAX_RESULT))
                        validate_page(generated, page, approval)
                        pages[identifier] = generated
        if page_id is not None:
            if page_id not in pages:
                return {**status, 'available_page_ids': list(pages), 'page_available': False}
            return {**status, 'page': pages[page_id]}
        return {**status, 'title': compiled['title'], 'pages': [
            {'id': page['id'], 'title': page['title'], 'source_files': len(page['files']),
             'content_bytes': len(pages[page['id']]['content'].encode('utf-8'))}
            for page in compiled['pages'] if page['id'] in pages], 'available_page_ids': list(pages)}

    def dispatch(self, request):
        if type(request) is not dict:
            raise Refused('A single JSON request object is required')
        operation = request.get('operation')
        if operation not in {'start', 'status', 'cancel', 'result'}:
            raise Refused('Unsupported generation operation')
        if operation != 'start':
            shape(request, ('operation', 'run_id', 'page_id') if operation == 'result' and 'page_id' in request else ('operation', 'run_id'))
        with self.locked():
            if operation == 'start':
                return self.start(request)
            if operation == 'result':
                return self.result(request['run_id'], request.get('page_id'))
            return getattr(self, operation)(request['run_id'])


def main():
    try:
        if len(sys.argv) != 1 or os.getuid() != 0:
            raise Refused('Use the installed root-owned SSH controller with JSON stdin')
        raw = sys.stdin.buffer.read(MAX_REQUEST + 1)
        if not raw or len(raw) > MAX_REQUEST:
            raise Refused('Request exceeds its bounded transfer size')
        result = Controller().dispatch(parse(raw))
        output = encoded(result)
        if len(output) > MAX_RESULT:
            raise Refused('Result exceeds its response bound')
        sys.stdout.buffer.write(output)
    except Refused as error:
        print(json.dumps({'error': str(error)}))
        return 1
    except (OSError, ValueError, TypeError, KeyError, SourceError, PlanError, RuntimeError):
        print(json.dumps({'error': 'Generation operation failed closed; inspect the private run with the operator'}))
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
