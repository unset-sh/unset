"""Local proposal boundaries with real committed Git blobs and synthetic scanner results."""
import base64
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('wiki_preparation', Path(__file__).with_name('prepare.py'))
prepare = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(prepare)


def git(root, *args):
    return subprocess.check_output(['git', '-C', str(root), *args], stderr=subprocess.DEVNULL, text=True).strip()


class PreparationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        git(self.root, 'init', '-q')
        git(self.root, 'config', 'user.name', 'Alex')
        git(self.root, 'config', 'user.email', '188017560+Undefined6799@users.noreply.github.com')
        (self.root / '.agents/tools/.state').mkdir(parents=True)
        (self.root / '.agents/deepwiki').mkdir()
        (self.root / 'apps/api').mkdir(parents=True)
        (self.root / 'README.md').write_text('# Fixture\nA small application.\n')
        (self.root / 'apps/api/example.ts').write_text('export const answer = 42;\n')
        self.plan = {'schema': 1, 'title': 'Fixture', 'description': 'Synthetic application',
                     'repo_notes': [{'content': 'Describe only supplied evidence.'}],
                     'pages': [{'id': 'overview', 'title': 'Overview', 'purpose': 'Explain the entry point',
                                'parent': None, 'files': ['README.md', 'apps/api/example.ts']}]}
        (self.root / prepare.PLAN_PATH).write_text(json.dumps(self.plan) + '\n')
        git(self.root, 'add', '.')
        git(self.root, 'commit', '-qm', 'Add fixture')
        self.commit = git(self.root, 'rev-parse', 'HEAD')

    def tearDown(self):
        self.temp.cleanup()

    def proposal(self):
        with patch.object(prepare, 'scan_sources', return_value={'scanner': 'trivy', 'secrets_found': 0, 'offline': True}) as scan:
            result = prepare.prepare(self.commit, self.root)
            scan.assert_called_once()
        return result

    def test_committed_snapshot_and_plan_ignore_uncommitted_edits_and_no_remote_process(self):
        (self.root / prepare.PLAN_PATH).write_text('{"uncommitted": true}')
        (self.root / 'apps/api/example.ts').write_text('uncommitted change\n')
        proposal = self.proposal()
        self.assertFalse(proposal['generation_started'])
        self.assertEqual(proposal['page_count'], 1)
        payload = prepare.bundle(proposal['prepared_id'], 1_000_000, self.root)
        self.assertEqual(base64.b64decode(payload['files']['apps/api/example.ts']), b'export const answer = 42;\n')
        self.assertEqual(json.loads(base64.b64decode(payload['plan_b64'])), self.plan)
        self.assertEqual(payload['operation'], 'start')
        self.assertNotIn('approval_b64', payload)

    def test_duplicate_preparation_is_stable_and_never_changes_budget(self):
        first = self.proposal()
        second = self.proposal()
        self.assertEqual(first, second)
        directory = prepare.state_root(self.root) / first['prepared_id']
        self.assertFalse((directory / 'approval.json').exists())
        for budget in [0, -1, 100_000_001, 327679, True, '1000000']:
            with self.assertRaises(prepare.Refused):
                prepare.bundle(first['prepared_id'], budget, self.root)

    def test_changed_source_and_plan_or_symlink_are_rejected_before_upload(self):
        proposal = self.proposal()
        directory = prepare.state_root(self.root) / proposal['prepared_id']
        path = directory / 'files/apps/api/example.ts'
        path.chmod(0o600)
        path.write_text('changed source\n')
        with self.assertRaises(Exception):
            prepare.bundle(proposal['prepared_id'], 1_000_000, self.root)
        path.unlink()
        path.symlink_to(self.root / 'README.md')
        with self.assertRaises(Exception):
            prepare.bundle(proposal['prepared_id'], 1_000_000, self.root)
        self.assertEqual((self.root / 'README.md').read_text(), '# Fixture\nA small application.\n')
        for identity in ['../outside', 'a' * 63, '/tmp/other']:
            with self.assertRaises(prepare.Refused):
                prepare.bundle(identity, 1_000_000, self.root)

    def test_symlink_plan_in_commit_is_not_followed(self):
        path = self.root / prepare.PLAN_PATH
        path.unlink()
        path.symlink_to('../../README.md')
        git(self.root, 'add', '.')
        git(self.root, 'commit', '-qm', 'Change fixture plan')
        with self.assertRaises(prepare.Refused):
            prepare.prepare(git(self.root, 'rev-parse', 'HEAD'), self.root)

    def test_scanner_failure_or_findings_stop_preparation_without_exposing_values(self):
        for code, report in [(1, {}), (0, {'Results': [{'Secrets': [{'Match': 'synthetic-sensitive-value'}]}]})]:
            result = subprocess.CompletedProcess([], code, json.dumps(report).encode(), b'synthetic-sensitive-value')
            with patch.object(prepare.subprocess, 'run', return_value=result) as run:
                with self.assertRaises(prepare.Refused) as caught:
                    prepare.scan_sources(self.root, self.root)
                self.assertNotIn('synthetic-sensitive-value', str(caught.exception))
                self.assertIn('--offline-scan', run.call_args.args[0])
                self.assertIn('--skip-db-update', run.call_args.args[0])


if __name__ == '__main__':
    unittest.main()
