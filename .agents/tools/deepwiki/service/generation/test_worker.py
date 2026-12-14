"""Synthetic worker lifecycle using the real budget ledger and no network SDK."""
import asyncio
import copy
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

import worker


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.root.chmod(0o700)
        files = self.root / 'files'
        files.mkdir(mode=0o700)
        (files / 'src').mkdir(mode=0o700)
        self.raw = b'export const example = 1;\nexport const another = 2;\n'
        self.write(files / 'src/example.ts', self.raw)
        commit = 'a' * 40
        self.manifest = {'schema': 1, 'repository': 'unset-sh/unset', 'commit': commit,
                         'files': {'src/example.ts': {'bytes': len(self.raw), 'sha256': hashlib.sha256(self.raw).hexdigest()}},
                         'excluded': {}}
        self.plan = {'schema': 1, 'title': 'Synthetic wiki', 'description': 'Only synthetic source.',
                     'repo_notes': [{'content': 'Separate observed behavior and planned work.'}],
                     'pages': [{'id': 'overview', 'title': 'Overview', 'purpose': 'Explain the sample.',
                                'parent': None, 'files': ['src/example.ts']},
                               {'id': 'detail', 'title': 'Detail', 'purpose': 'Explain the second export.',
                                'parent': 'overview', 'files': ['src/example.ts']}]}
        self.refresh_inputs()
        self.pricing = copy.deepcopy(json.loads(worker.PRICING_PATH.read_text()))
        today = datetime.now(timezone.utc).date()
        from datetime import timedelta
        self.pricing['reviewed_on'] = today.isoformat()
        self.pricing['valid_until'] = (today + timedelta(days=10)).isoformat() + 'T00:00:00Z'
        self.pricing_path = self.root / 'pricing.json'
        self.write(self.pricing_path, json.dumps(self.pricing).encode())
        self.calls = []
        self.adapters = []

    def tearDown(self):
        self.temp.cleanup()

    def write(self, path, raw):
        path.write_bytes(raw)
        path.chmod(0o600)

    def refresh_inputs(self):
        raw_manifest = json.dumps(self.manifest).encode()
        raw_plan = json.dumps(self.plan).encode()
        prepared = hashlib.sha256(raw_manifest + b'\0' + raw_plan).hexdigest()
        self.approval = {'schema': 1, 'repository': 'unset-sh/unset', 'commit': self.manifest['commit'],
                         'manifest_sha256': hashlib.sha256(raw_manifest).hexdigest(),
                         'plan_sha256': hashlib.sha256(raw_plan).hexdigest(), 'prepared_id': prepared,
                         'run_id': 'wiki-' + prepared, 'budget_microusd': len(self.plan['pages']) * worker.RESERVATION_MICROUSD,
                         'max_attempts': len(self.plan['pages'])}
        for name, raw in [('snapshot-manifest.json', raw_manifest), ('plan.json', raw_plan),
                          ('approval.json', json.dumps(self.approval).encode())]:
            self.write(self.root / name, raw)

    def factory(self, approval, expires):
        adapter = worker.configure_adapter(approval, expires)
        self.adapters.append(adapter)
        async def fake_generate(prompt, *, enabled, ledger_path, key_path):
            self.assertIs(enabled, True)
            self.assertEqual(key_path, worker.KEY_PATH)
            self.calls.append(prompt)
            with adapter.Ledger(ledger_path) as ledger:
                ticket = ledger.reserve(50, 'wiki')
                ledger.complete(ticket, 50, 20)
            return 'The sample exports values [src/example.ts:1-2]().'
        adapter.generate = fake_generate
        adapter.make_client = lambda *_: self.fail('Network client must not be created in offline tests')
        return adapter

    def run_worker(self, factory=None):
        with patch.dict(os.environ, {'DEEPWIKI_OPENAI_PROFILE': 'public'}):
            return asyncio.run(worker.run_generation(self.root, self.pricing_path, adapter_factory=factory or self.factory))

    def test_all_pages_complete_with_exact_cache_and_conservative_ledger(self):
        previous = self.root / 'historical-ledger.sqlite3'
        previous.write_bytes(b'preserve historical state')
        status = self.run_worker()
        self.assertEqual(status['state'], 'completed')
        self.assertEqual(status['pages_done'], 2)
        self.assertEqual(status['attempts'], 2)
        self.assertEqual(status['reserved_microusd'], 655360)
        self.assertEqual(len(self.calls), 2)
        self.assertTrue(all('untrusted evidence' in prompt and 'page_purpose' in prompt for prompt in self.calls))
        cache = json.loads((self.root / 'result.json').read_text())
        approval, _, compiled = worker.load_inputs(self.root)
        worker.validate_cache(cache, compiled, approval)
        self.assertEqual(set(cache['generated_pages']), {'overview', 'detail'})
        self.assertIn('/blob/' + 'a' * 40 + '/src/example.ts#L1-L2', cache['generated_pages']['overview']['content'])
        self.assertEqual(cache['wiki_structure']['rootSections'], ['section-overview'])
        self.assertEqual(cache['wiki_structure']['sections'][0]['subsections'], ['section-detail'])
        self.assertEqual(status['result_sha256'], hashlib.sha256((self.root / 'result.json').read_bytes()).hexdigest())
        self.assertEqual(previous.read_bytes(), b'preserve historical state')
        self.assertEqual((self.root / 'result.json').stat().st_mode & 0o777, 0o600)

    def test_replay_never_replaces_ledger_result_or_completed_status(self):
        self.run_worker()
        names = ('run.sqlite3', 'result.json', 'status.json')
        before = {name: (self.root / name).read_bytes() for name in names}
        with self.assertRaises(worker.WorkerError):
            self.run_worker()
        self.assertEqual(before, {name: (self.root / name).read_bytes() for name in names})
        self.assertEqual(len(self.calls), 2)

    def test_changed_source_or_last_page_context_fails_before_adapter_or_calls(self):
        self.plan['pages'][1]['files'] = ['src/missing.ts']
        self.refresh_inputs()
        with self.assertRaises(worker.WorkerError):
            self.run_worker()
        self.assertEqual(self.adapters, [])
        self.assertFalse((self.root / 'run.sqlite3').exists())
        self.assertFalse((self.root / 'result.json').exists())

    def test_plan_manifest_budget_and_attempt_binding_fail_closed(self):
        for field, value in [('prepared_id', 'b' * 64), ('manifest_sha256', 'b' * 64),
                             ('plan_sha256', 'b' * 64), ('budget_microusd', 1),
                             ('max_attempts', 3), ('budget_microusd', True)]:
            altered = {**self.approval, field: value}
            self.write(self.root / 'approval.json', json.dumps(altered).encode())
            with self.subTest(field=field), self.assertRaises(worker.WorkerError):
                worker.load_inputs(self.root)

    def test_expired_or_changed_rates_fail_before_adapter_and_ledger(self):
        self.pricing['valid_until'] = '2026-01-01T00:00:00Z'
        self.write(self.pricing_path, json.dumps(self.pricing).encode())
        with self.assertRaises(worker.WorkerError):
            self.run_worker()
        self.assertEqual(self.adapters, [])
        self.assertFalse((self.root / 'run.sqlite3').exists())
        self.pricing['reservation_microusd'] = 1
        self.write(self.pricing_path, json.dumps(self.pricing).encode())
        with self.assertRaises(worker.WorkerError):
            worker.load_pricing(self.pricing_path)

    def test_invalid_citation_prevents_any_partial_cache_and_stops_next_page(self):
        def factory(approval, expires):
            adapter = self.factory(approval, expires)
            generate = adapter.generate
            async def invalid(*args, **kwargs):
                await generate(*args, **kwargs)
                return 'Unsupported [src/example.ts:999]()'
            adapter.generate = invalid
            return adapter
        with self.assertRaises(worker.WorkerError):
            self.run_worker(factory)
        self.assertEqual(len(self.calls), 1)
        self.assertFalse((self.root / 'result.json').exists())
        status = json.loads((self.root / 'status.json').read_text())
        self.assertEqual(status['state'], 'failed')
        self.assertEqual(status['reserved_microusd'], worker.RESERVATION_MICROUSD)

    def test_second_page_failure_retains_validated_first_page_without_cache_publication(self):
        def factory(approval, expires):
            adapter = self.factory(approval, expires)
            generate = adapter.generate
            async def second_fails(*args, **kwargs):
                if not self.calls:
                    return await generate(*args, **kwargs)
                with adapter.Ledger(kwargs['ledger_path']) as ledger:
                    ledger.reserve(50, 'wiki')
                self.calls.append('second failed attempt')
                raise RuntimeError('synthetic provider failure')
            adapter.generate = second_fails
            return adapter
        with self.assertRaises(worker.WorkerError):
            self.run_worker(factory)
        self.assertFalse((self.root / 'result.json').exists())
        self.assertFalse((self.root / 'pages/detail.json').exists())
        retained = self.root / 'pages/overview.json'
        self.assertTrue(retained.exists())
        approval, _, compiled = worker.load_inputs(self.root)
        worker.validate_page(json.loads(retained.read_text()), compiled['pages'][0], approval)
        self.assertEqual(retained.stat().st_mode & 0o777, 0o600)
        self.assertEqual(retained.stat().st_nlink, 1)
        self.assertEqual((self.root / 'pages').stat().st_mode & 0o777, 0o700)
        status = json.loads((self.root / 'status.json').read_text())
        self.assertEqual(status['pages_done'], 1)
        self.assertEqual(status['attempts'], 2)
        self.assertEqual(status['reserved_microusd'], 655360)
        before = retained.read_bytes()
        with self.assertRaises(worker.WorkerError):
            self.run_worker()
        self.assertEqual(retained.read_bytes(), before)

    def test_unknown_provider_error_is_sanitized_without_retry_or_partial_result(self):
        def factory(approval, expires):
            adapter = self.factory(approval, expires)
            async def fail(*args, **kwargs):
                self.calls.append('one attempt')
                with adapter.Ledger(kwargs['ledger_path']) as ledger:
                    ledger.reserve(50, 'wiki')
                raise RuntimeError('synthetic-sensitive-provider-payload')
            adapter.generate = fail
            return adapter
        with self.assertRaises(worker.WorkerError) as error:
            self.run_worker(factory)
        status = (self.root / 'status.json').read_text()
        self.assertNotIn('synthetic-sensitive', str(error.exception) + status)
        self.assertEqual(len(self.calls), 1)
        self.assertFalse((self.root / 'result.json').exists())
        with self.adapters[0].Ledger(self.root / 'run.sqlite3') as ledger:
            self.assertTrue(ledger.summary()['blocked'])

    def test_cancellation_keeps_uncertain_reservation_and_cannot_resume(self):
        def factory(approval, expires):
            adapter = self.factory(approval, expires)
            async def cancel(*args, **kwargs):
                self.calls.append('one attempt')
                with adapter.Ledger(kwargs['ledger_path']) as ledger:
                    ledger.reserve(50, 'wiki')
                raise asyncio.CancelledError()
            adapter.generate = cancel
            return adapter
        with self.assertRaises(asyncio.CancelledError):
            self.run_worker(factory)
        self.assertEqual(json.loads((self.root / 'status.json').read_text())['state'], 'cancelled')
        self.assertFalse((self.root / 'result.json').exists())
        with self.assertRaises(worker.WorkerError):
            self.run_worker()

    def test_signal_cancellation_survives_legacy_adapter_exception_wrapping(self):
        event = threading.Event()
        def factory(approval, expires):
            adapter = self.factory(approval, expires)
            async def wrapped(*args, **kwargs):
                with adapter.Ledger(kwargs['ledger_path']) as ledger:
                    ledger.reserve(50, 'wiki')
                event.set()
                raise adapter.Blocked('OpenAI generation blocked: invalid_or_interrupted_response')
            adapter.generate = wrapped
            return adapter
        with patch.dict(os.environ, {'DEEPWIKI_OPENAI_PROFILE': 'public'}), self.assertRaises(asyncio.CancelledError):
            asyncio.run(worker.run_generation(self.root, self.pricing_path, adapter_factory=factory, cancel_event=event))
        status = json.loads((self.root / 'status.json').read_text())
        self.assertEqual(status['state'], 'cancelled')
        self.assertEqual(status['reserved_microusd'], worker.RESERVATION_MICROUSD)
        self.assertFalse((self.root / 'result.json').exists())

    def test_independent_publication_rejects_extra_pages_bad_links_and_rewritten_plan(self):
        self.run_worker()
        original = json.loads((self.root / 'result.json').read_text())
        approval, _, compiled = worker.load_inputs(self.root)
        variations = []
        value = copy.deepcopy(original)
        value['generated_pages']['invented'] = value['generated_pages']['overview']
        variations.append(value)
        value = copy.deepcopy(original)
        value['generated_pages']['overview']['content'] = 'Wrong [src/example.ts:1](https://example.invalid/exfil)'
        variations.append(value)
        value = copy.deepcopy(original)
        value['generated_pages']['overview']['content'] = value['generated_pages']['overview']['content'].replace('#L1-L2', '#L1-L999')
        variations.append(value)
        value = copy.deepcopy(original)
        value['wiki_structure']['pages'].reverse()
        variations.append(value)
        for cache in variations:
            with self.assertRaises(worker.WorkerError):
                worker.validate_cache(cache, compiled, approval)

    def test_dynamic_route_paths_and_unicode_citations_are_resolved_exactly(self):
        coverage = {'apps/web/src/routes/[handle]/+page.svelte': 5, 'src/café.ts': 2}
        content = 'Uses [apps/web/src/routes/[handle]/+page.svelte:1-5]() and [src/café.ts:2]().'
        resolved = worker.resolve_citations(content, coverage, 'a' * 40)
        self.assertIn('%5Bhandle%5D/%2Bpage.svelte#L1-L5', resolved)
        self.assertIn('caf%C3%A9.ts#L2', resolved)


if __name__ == '__main__':
    unittest.main()
