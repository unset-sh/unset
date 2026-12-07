"""Offline controller boundaries: no SSH, Docker daemon, credentials or model calls."""
import base64
import copy
import fcntl
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import controller as c
import worker


def b64(raw):
    return base64.b64encode(raw).decode()


def payload(title='Architecture'):
    raw = b'export const answer = 42;\n'
    manifest = {'schema': 1, 'repository': 'unset-sh/unset', 'commit': '1' * 40,
        'files': {'apps/api/src/example.ts': {'bytes': len(raw), 'sha256': c.sha(raw),
            'git_blob': hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest()}}, 'excluded': {}}
    plan = {'schema': 1, 'title': title, 'description': 'Selected implementation.', 'repo_notes': [],
        'pages': [{'id': 'architecture', 'title': 'Architecture', 'purpose': 'Explain the implementation.',
                   'parent': None, 'files': list(manifest['files'])}]}
    return repack(manifest, plan, {'apps/api/src/example.ts': b64(raw)})


def repack(manifest, plan, files):
    manifest_raw, plan_raw = c.encoded(manifest), c.encoded(plan)
    return {'operation': 'start', 'prepared_id': c.sha(manifest_raw + b'\0' + plan_raw),
            'manifest_b64': b64(manifest_raw), 'plan_b64': b64(plan_raw), 'files': files,
            'budget_microusd': c.RESERVATION}


def worker_info(run_id, directory, code):
    return {'id': c.sha(run_id.encode()), 'name': '/unset-' + run_id, 'image': c.IMAGE,
        'labels': {c.OWNER_LABEL: c.OWNER, c.OWNER_LABEL + '.run': run_id}, 'state': 'created', 'exit_code': 0,
        'health': None, 'user': '0:0', 'entrypoint': ['/opt/venv/bin/python'],
        'command': ['/opt/deepwiki-generation/generation/worker.py'],
        'readonly': True, 'privileged': False, 'cap_add': None, 'cap_drop': ['ALL'],
        'security': ['no-new-privileges:true'], 'memory': 4 * 1024**3, 'cpus': 1_000_000_000,
        'pids': 256, 'devices': [], 'device_requests': [], 'restart': 'no', 'init': True,
        'tmpfs': dict(c.TMPFS), 'networks': {c.NETWORK: {'IPAddress': '172.19.0.4'}},
        'ports': {'3000/tcp': None}, 'mounts': [
            {'Type': 'bind', 'Destination': target, 'Source': source, 'RW': not readonly}
            for target, (source, readonly) in c.expected_mounts(directory, code).items()]}


class FakeDocker:
    def __init__(self, volume):
        self.volume_root = volume
        self.containers = {}
        self.calls = []
        self.fail_start = False
        self.mutate_created = None
        self.main = {'id': 'f' * 64, 'name': '/' + c.MAIN, 'image': c.IMAGE, 'state': 'running',
            'health': 'healthy', 'ports': {'3000/tcp': None}, 'networks': {c.NETWORK: {'IPAddress': '172.19.0.3'}},
            'mounts': [{'Type': 'volume', 'Name': c.VOLUME, 'Source': str(volume), 'Destination': '/root/.adalflow'}]}
        self.volume_info = {'name': c.VOLUME, 'driver': 'local', 'scope': 'local',
                            'mountpoint': str(volume), 'options': None}

    def inspect(self, value):
        self.calls.append(('inspect', value))
        return copy.deepcopy(self.main if value == c.MAIN else self.containers[value])

    def volume(self):
        self.calls.append(('volume',))
        return copy.deepcopy(self.volume_info)

    def owned(self):
        self.calls.append(('owned',))
        return copy.deepcopy(list(self.containers.values()))

    def find(self, run_id):
        self.calls.append(('find', run_id))
        return copy.deepcopy(next((value for value in self.containers.values()
            if value['name'] == '/unset-' + run_id), None))

    def create(self, run_id, directory, code):
        self.calls.append(('create', run_id))
        info = worker_info(run_id, directory, code)
        if self.mutate_created:
            self.mutate_created(info)
        self.containers[info['id']] = info
        return info['id']

    def start(self, identity):
        self.calls.append(('start', identity))
        self.containers[identity]['state'] = 'running'
        if self.fail_start:
            raise c.Refused('Synthetic uncertain launch')

    def stop(self, identity):
        self.calls.append(('stop', identity))
        self.containers[identity]['state'] = 'exited'
        self.containers[identity]['exit_code'] = 137


class ControllerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.private = self.base / 'private'
        self.private.mkdir(mode=0o700)
        self.volume = self.base / 'volume'
        self.volume.mkdir(mode=0o700)
        (self.volume / 'wikicache').mkdir(mode=0o700)
        self.docker = FakeDocker(self.volume)
        self.controller = c.Controller(self.private / 'runs', self.docker,
            self.base / 'code', self.volume, trusted_ancestor=self.base)
        self.request = payload()
        self.run_id = 'wiki-' + self.request['prepared_id']

    def tearDown(self):
        self.temp.cleanup()

    def start(self):
        return self.controller.dispatch(self.request)

    def command(self, operation, **extra):
        return self.controller.dispatch({'operation': operation, 'run_id': self.run_id, **extra})

    def run_directory(self):
        return self.controller.runs / self.run_id

    def make_result(self):
        directory, approval, compiled = self.controller.load(self.run_id)
        pages = {}
        for page in compiled['pages']:
            content = worker.resolve_citations('The answer is exported. [apps/api/src/example.ts:1]()',
                                                page['coverage'], approval['commit'])
            pages[page['id']] = {**worker.page_metadata(page), 'content': content}
        cache = {'wiki_structure': worker.structure(compiled), 'generated_pages': pages,
            'repo_url': None, 'repo': {'owner': 'unset-sh', 'repo': worker.cache_repo(approval),
                'type': 'local', 'token': None, 'localPath': None, 'repoUrl': None},
            'provider': 'openai', 'model': 'gpt-6.2-sol'}
        return directory, approval, compiled, cache

    def complete(self, mutate=None, exit_code=0):
        directory, approval, compiled, cache = self.make_result()
        if mutate:
            mutate(cache)
        raw = c.encoded(cache)
        c.write_exclusive(directory / 'result.json', raw)
        c.write_exclusive(directory / 'status.json', c.encoded({'state': 'completed', 'pages_done': 1,
            'pages_total': 1, 'current_page_id': None, 'result_sha256': c.sha(raw)}))
        info = self.docker.containers[c.sha(self.run_id.encode())]
        info.update(state='exited', exit_code=exit_code)
        return cache, approval

    def test_start_private_immutable_identity_and_idempotent_duplicate(self):
        first = self.start()
        self.assertTrue(first['generation_started'])
        self.assertEqual(first['run_id'], self.run_id)
        directory = self.run_directory()
        for path in directory.rglob('*'):
            self.assertEqual(path.stat().st_mode & 0o777, 0o700 if path.is_dir() else 0o400)
        self.assertEqual(self.start()['state'], 'starting')
        self.assertEqual([x[0] for x in self.docker.calls].count('create'), 1)
        self.assertEqual([x[0] for x in self.docker.calls].count('start'), 1)
        self.assertFalse((directory / 'run.sqlite3').exists())

    def test_no_budget_or_wrong_type_never_calls_docker(self):
        for value in (None, True, 2.2, 0, -1, 100_000_001, c.RESERVATION - 1):
            with self.subTest(value=value):
                request = copy.deepcopy(self.request)
                request['budget_microusd'] = value
                with self.assertRaises(c.Refused):
                    self.controller.dispatch(request)
        request = copy.deepcopy(self.request)
        del request['budget_microusd']
        with self.assertRaises(c.Refused):
            self.controller.dispatch(request)
        self.assertEqual(self.docker.calls, [])

    def test_forbidden_path_hash_inventory_and_prepared_identity(self):
        for mutation in ('path', 'hash', 'extra', 'identity', 'repository', 'commit', 'base64'):
            with self.subTest(mutation=mutation):
                request = copy.deepcopy(self.request)
                manifest = json.loads(base64.b64decode(request['manifest_b64']))
                plan = json.loads(base64.b64decode(request['plan_b64']))
                if mutation == 'path':
                    record = manifest['files'].pop('apps/api/src/example.ts')
                    manifest['files']['apps/api/../../.ssh/id_ed25519'] = record
                    request['files'] = {'apps/api/../../.ssh/id_ed25519': next(iter(request['files'].values()))}
                elif mutation == 'hash':
                    manifest['files']['apps/api/src/example.ts']['sha256'] = '0' * 64
                elif mutation == 'extra':
                    request['files']['README.md'] = b64(b'extra')
                elif mutation == 'repository':
                    manifest['repository'] = 'different/repository'
                elif mutation == 'commit':
                    manifest['commit'] = 'staging'
                request = repack(manifest, plan, request['files'])
                if mutation == 'identity':
                    request['prepared_id'] = '0' * 64
                elif mutation == 'base64':
                    request['files']['apps/api/src/example.ts'] = '!!secret!!'
                with self.assertRaises(c.Refused):
                    self.controller.dispatch(request)
        self.assertEqual(self.docker.calls, [])

    def test_invalid_plan_never_creates_worker_or_leaves_stage(self):
        request = copy.deepcopy(self.request)
        plan = json.loads(base64.b64decode(request['plan_b64']))
        plan['pages'][0]['files'] = ['apps/api/src/absent.ts']
        request = repack(json.loads(base64.b64decode(request['manifest_b64'])), plan, request['files'])
        with self.assertRaises(c.PlanError):
            self.controller.dispatch(request)
        self.assertEqual(self.docker.calls, [])
        self.assertEqual(list(self.controller.runs.glob('.stage-*')), [])

    def test_duplicate_cannot_change_budget_or_modify_inputs(self):
        self.start()
        changed = {**self.request, 'budget_microusd': c.RESERVATION + 1}
        with self.assertRaises(c.Refused):
            self.controller.dispatch(changed)
        path = self.run_directory() / 'files/apps/api/src/example.ts'
        path.chmod(0o600)
        path.write_text('changed')
        with self.assertRaises(c.SourceError):
            self.start()
        self.assertEqual([x[0] for x in self.docker.calls].count('start'), 1)

    def test_global_lock_and_one_active_worker(self):
        with self.controller.locked():
            with self.assertRaises(c.Refused):
                self.start()
        self.start()
        with self.assertRaises(c.Refused):
            self.controller.dispatch(payload('A different immutable proposal'))
        self.assertEqual([x[0] for x in self.docker.calls].count('start'), 1)

    def test_uncertain_launch_never_retries(self):
        self.docker.fail_start = True
        with self.assertRaises(c.Refused):
            self.start()
        self.start()
        self.assertEqual([x[0] for x in self.docker.calls].count('start'), 1)
        self.assertTrue(self.run_directory().exists())

    def test_inspection_refuses_wrong_image_privilege_ports_network_mounts(self):
        mutations = [lambda i: i.update(image='untrusted:latest'), lambda i: i.update(privileged=True),
            lambda i: i.update(ports={'8001/tcp': [{'HostPort': '8001'}]}),
            lambda i: i.update(networks={'host': {}}),
            lambda i: i['mounts'].append({'Type': 'bind', 'Destination': '/var/run/docker.sock',
                                        'Source': '/var/run/docker.sock', 'RW': True}),
            lambda i: i.update(device_requests=[{'Capabilities': [['gpu']]}])]
        for mutation in mutations:
            with self.subTest(mutation=mutation):
                info = worker_info(self.run_id, self.run_directory(), self.controller.code)
                mutation(info)
                with self.assertRaises(c.Refused):
                    c.verify_worker(info, self.run_id, self.run_directory(), self.controller.code)
        self.docker.mutate_created = lambda i: i.update(privileged=True)
        with self.assertRaises(c.Refused):
            self.start()
        self.assertFalse(any(call[0] == 'start' for call in self.docker.calls))

    def test_existing_services_or_volume_mismatch_prevents_create(self):
        self.docker.main['ports'] = {'8001/tcp': [{'HostPort': '8001'}]}
        with self.assertRaises(c.Refused):
            self.start()
        self.docker.main['ports'] = {}
        self.docker.volume_info['options'] = {'device': '/another/path'}
        with self.assertRaises(c.Refused):
            self.start()
        self.assertFalse(any(call[0] == 'create' for call in self.docker.calls))

    def test_cancel_only_verified_worker_and_no_restart_or_removal(self):
        self.start()
        self.assertEqual(self.command('cancel')['state'], 'cancelled')
        self.assertEqual(self.start()['state'], 'cancelled')
        self.command('cancel')
        stops = [call for call in self.docker.calls if call[0] == 'stop']
        self.assertEqual(stops, [('stop', c.sha(self.run_id.encode()))])
        self.assertEqual([call[0] for call in self.docker.calls].count('start'), 1)
        self.assertTrue(self.run_directory().exists())

    def test_cancel_refuses_changed_owner_without_stopping(self):
        self.start()
        self.docker.containers[c.sha(self.run_id.encode())]['labels'][c.OWNER_LABEL] = 'somebody-else'
        with self.assertRaises(c.Refused):
            self.command('cancel')
        self.assertFalse(any(call[0] == 'stop' for call in self.docker.calls))

    def test_completion_publishes_exact_cache_once_and_result_is_bounded(self):
        self.start()
        cache, approval = self.complete()
        first = self.command('status')
        self.assertEqual(first['state'], 'completed')
        self.assertTrue(first['published'])
        path = self.volume / 'wikicache' / worker.cache_filename(approval)
        self.assertEqual(json.loads(path.read_bytes()), cache)
        self.assertEqual(path.stat().st_nlink, 1)
        self.assertEqual(self.command('status'), first)
        result = self.command('result')
        self.assertEqual(result['available_page_ids'], ['architecture'])
        self.assertNotIn('content', result['pages'][0])
        page = self.command('result', page_id='architecture')
        self.assertEqual(page['page'], cache['generated_pages']['architecture'])
        with self.assertRaises(c.Refused):
            self.command('result', page_id='../../approval.json')

    def test_partial_validated_page_available_after_failure_without_publication(self):
        self.start()
        directory, _, _, cache = self.make_result()
        (directory / 'pages').mkdir(mode=0o700)
        c.write_exclusive(directory / 'pages/architecture.json', c.encoded(cache['generated_pages']['architecture']))
        c.write_exclusive(directory / 'status.json', c.encoded({'state': 'failed', 'pages_done': 1, 'pages_total': 1}))
        self.docker.containers[c.sha(self.run_id.encode())].update(state='exited', exit_code=1)
        result = self.command('result')
        self.assertEqual(result['available_page_ids'], ['architecture'])
        self.assertEqual(self.command('result', page_id='architecture')['page']['id'], 'architecture')
        self.assertEqual(list((self.volume / 'wikicache').iterdir()), [])

    def test_completed_status_while_worker_active_or_failed_exit_cannot_publish(self):
        self.start()
        self.complete(exit_code=1)
        self.assertEqual(self.command('status')['state'], 'interrupted')
        self.docker.containers[c.sha(self.run_id.encode())].update(state='running', exit_code=0)
        self.assertEqual(self.command('status')['state'], 'finalizing')
        self.assertEqual(list((self.volume / 'wikicache').iterdir()), [])

    def test_invalid_cache_or_wrong_result_digest_cannot_publish(self):
        self.start()
        self.complete(mutate=lambda cache: cache['generated_pages']['architecture'].update(content='No source citation.'))
        with self.assertRaises(worker.WorkerError):
            self.command('status')
        path = self.run_directory() / 'status.json'
        status = json.loads(path.read_bytes())
        status['result_sha256'] = '0' * 64
        c.atomic_state(path, status)
        with self.assertRaises(c.Refused):
            self.command('status')
        self.assertEqual(list((self.volume / 'wikicache').iterdir()), [])

    def test_existing_cache_collision_is_never_overwritten(self):
        self.start()
        _, approval = self.complete()
        path = self.volume / 'wikicache' / worker.cache_filename(approval)
        c.write_exclusive(path, b'previous cache')
        with self.assertRaises(c.Refused):
            self.command('status')
        self.assertEqual(path.read_bytes(), b'previous cache')
        self.assertFalse(any(path.name.startswith('.generation-') for path in path.parent.iterdir()))

    def test_result_symlink_hardlink_and_oversized_files_are_rejected(self):
        self.start()
        self.complete()
        path = self.run_directory() / 'result.json'
        retained = self.run_directory() / 'retained'
        path.rename(retained)
        path.symlink_to(retained)
        with self.assertRaises(OSError):
            self.command('status')
        path.unlink()
        os.link(retained, path)
        with self.assertRaises(c.Refused):
            self.command('status')
        path.unlink()
        c.write_exclusive(path, b'x' * (c.MAX_RESULT + 1))
        with self.assertRaises(c.Refused):
            self.command('status')

    def test_unsafe_cache_directory_cannot_publish(self):
        self.start()
        self.complete()
        cache_root = self.volume / 'wikicache'
        cache_root.rename(self.volume / 'old-wikicache')
        cache_root.symlink_to(self.volume / 'old-wikicache')
        with self.assertRaises(c.Refused):
            self.command('status')
        self.assertEqual(list((self.volume / 'old-wikicache').iterdir()), [])

    def test_readonly_request_rejects_extra_fields_and_unknown_operations(self):
        for request in ({'operation': 'status', 'run_id': self.run_id, 'path': '/etc/passwd'},
                        {'operation': 'shell', 'run_id': self.run_id},
                        {'operation': 'result', 'run_id': '../elsewhere'}):
            with self.assertRaises((c.Refused, FileNotFoundError)):
                self.controller.dispatch(request)
        self.assertEqual(self.docker.calls, [])

    def test_json_duplicate_keys_and_nonfinite_numbers_rejected(self):
        for raw in (b'{"operation":"status","operation":"start"}', b'{"budget":NaN}', b'{"budget":Infinity}'):
            with self.assertRaises(c.Refused):
                c.parse(raw)


class DockerCommandTests(unittest.TestCase):
    def test_fixed_create_has_only_reviewed_mounts_limits_and_no_publication(self):
        docker = c.Docker()
        with patch.object(docker, 'command', return_value='a' * 64) as command:
            docker.create('wiki-' + 'b' * 64, Path('/srv/deepwiki-generation/runs/wiki-' + 'b' * 64), c.CODE)
        args = command.call_args.args[0]
        self.assertNotIn('--publish', args)
        self.assertNotIn('--gpus', args)
        self.assertNotIn('--privileged', args)
        self.assertNotIn('--rm', args)
        self.assertEqual(args[-2:], [c.IMAGE, '/opt/deepwiki-generation/generation/worker.py'])
        self.assertEqual(args[args.index('--memory') + 1], '4g')
        self.assertEqual(args[args.index('--cpus') + 1], '1')
        self.assertEqual(args[args.index('--network') + 1], c.NETWORK)
        mounts = [args[index + 1] for index, value in enumerate(args) if value == '--mount']
        self.assertEqual(len(mounts), 9)
        self.assertEqual(sum(not mount.endswith(',readonly') for mount in mounts), 1)
        self.assertTrue(any('src=' + str(c.KEY) + ',' in mount and mount.endswith(',readonly') for mount in mounts))
        self.assertNotIn(str(c.VOLUME_ROOT), ' '.join(mounts))
        self.assertNotIn('docker.sock', ' '.join(mounts))
        self.assertNotIn('Config.Env', c.INSPECT_FORMAT)


if __name__ == '__main__':
    unittest.main()
