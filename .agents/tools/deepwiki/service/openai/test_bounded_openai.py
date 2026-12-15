import asyncio
import importlib.util
import json
import multiprocessing
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('bounded_openai', Path(__file__).with_name('bounded_openai.py'))
if SPEC is not None and SPEC.loader is not None and Path(SPEC.origin).exists():
    module = importlib.util.module_from_spec(SPEC)
    SPEC.loader.exec_module(module)
else:
    module = None

class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(module, 'bounded OpenAI implementation is missing')
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.root.chmod(0o700)
        self.path = self.root / 'run.sqlite3'
        module.initialize(self.path)
    def tearDown(self):
        if hasattr(self, 'temp'): self.temp.cleanup()
    def test_budget_survives_reopen_and_never_refunds_reservations(self):
        for i in range(15):
            with module.Ledger(self.path) as ledger:
                ticket = ledger.reserve(32768, 'wiki')
                ledger.complete(ticket, 100, 20)
        with module.Ledger(self.path) as ledger:
            self.assertEqual(ledger.summary()['reserved_microusd'], 4915200)
            with self.assertRaises(module.Blocked): ledger.reserve(1, 'wiki')
    def test_uncertain_attempt_permanently_blocks_restart(self):
        with module.Ledger(self.path) as ledger:
            ledger.reserve(100, 'wiki')
        with module.Ledger(self.path) as ledger:
            with self.assertRaises(module.Blocked): ledger.reserve(100, 'wiki')
    def test_second_owner_cannot_pass_exclusive_lock(self):
        with module.Ledger(self.path):
            with self.assertRaises(module.Blocked):
                with module.Ledger(self.path): pass
    def test_missing_corrupt_or_changed_ledger_is_never_recreated(self):
        with self.assertRaises(module.Blocked):
            with module.Ledger(self.root / 'missing'): pass
        with self.assertRaises(module.Blocked): module.initialize(self.path)
        self.path.write_bytes(b'broken')
        with self.assertRaises(module.Blocked):
            with module.Ledger(self.path): pass
    def test_input_limit_and_unknown_usage_fail_closed(self):
        with module.Ledger(self.path) as ledger:
            with self.assertRaises(module.Blocked): ledger.reserve(32769, 'wiki')
            self.assertEqual(ledger.summary()['attempts'], 0)
            ticket=ledger.reserve(100, 'wiki')
            with self.assertRaises(module.Blocked): ledger.complete(ticket, 101, 20)
        with module.Ledger(self.path) as ledger:
            with self.assertRaises(module.Blocked): ledger.reserve(100, 'wiki')
    def test_secret_file_permissions_and_multiline_rejected(self):
        p=self.root/'key';p.write_text('public-synthetic-key-not-real');p.chmod(0o600)
        self.assertEqual(module.read_key(p), 'public-synthetic-key-not-real')
        p.chmod(0o644)
        with self.assertRaises(module.Blocked): module.read_key(p)
        p.chmod(0o600);p.write_text('synthetic\nsecond')
        with self.assertRaises(module.Blocked): module.read_key(p)
    def test_default_disabled_does_not_read_key_or_contact_client(self):
        async def check():
            with self.assertRaises(module.Blocked):
                await module.generate('Synthetic', enabled=False, ledger_path=self.path, key_path=self.root/'absent')
        asyncio.run(check())
    def test_indexer_posts_one_fixed_call_and_does_not_open_the_key(self):
        opened = []
        real_open = os.open
        key = self.root / 'key'
        def spy(path, flags, *args, **kwargs):
            if os.fspath(path) == os.fspath(key):
                opened.append(path)
            return real_open(path, flags, *args, **kwargs)
        class Body:
            status = 200
            def read(self, _n):
                return b'{"text":"page"}'
            def __enter__(self):
                return self
            def __exit__(self, *_args):
                return False
        captured = {}
        def fake_open(_self, request, timeout=None):
            captured['url'] = request.full_url
            captured['body'] = json.loads(request.data.decode())
            return Body()
        async def check():
            env = {
                'DEEPWIKI_OPENAI_ROLE': 'indexer',
                'DEEPWIKI_OPENAI_ENABLED': 'yes',
                'DEEPWIKI_OPENAI_BROKER_URL': 'http://openai-broker:8099',
                'DEEPWIKI_EMBEDDER_TYPE': 'ollama',
            }
            with patch.dict(os.environ, env), patch('os.open', spy), patch.object(module.urllib.request.OpenerDirector, 'open', fake_open):
                with module.wiki_scope(module.APPROVED_REPO):
                    text = await module.generate('Synthetic page', ledger_path=self.path, key_path=key)
            self.assertEqual(text, 'page')
            env['DEEPWIKI_OPENAI_BROKER_URL'] = 'https://api.openai.com'
            with patch.dict(os.environ, env):
                with module.wiki_scope(module.APPROVED_REPO):
                    with self.assertRaises(module.Blocked):
                        await module.generate('Synthetic page', ledger_path=self.path, key_path=key)
        asyncio.run(check())
        self.assertEqual(opened, [])
        self.assertEqual(captured['url'], 'http://openai-broker:8099/generate')
        self.assertEqual(set(captured['body']), {'prompt', 'scope', 'repo_url', 'model'})

    def test_private_run_cannot_reuse_or_change_completed_public_ledger(self):
        for _ in range(8):
            with module.Ledger(self.path) as ledger:
                ticket=ledger.reserve(100,'wiki');ledger.complete(ticket,100,20)
        before=self.path.read_bytes()
        private=self.root/'private.sqlite3'
        with patch.object(module,'RUN_ID','unset-private-'+'a'*40+'-'+'b'*64),patch.object(module,'BUDGET_MICROUSD',10_000_000):
            with self.assertRaises(module.Blocked):
                with module.Ledger(self.path):pass
            with self.assertRaises(module.Blocked):module.initialize(self.path)
            module.initialize(private)
            for _ in range(15):
                with module.Ledger(private) as ledger:
                    ticket=ledger.reserve(100,'wiki');ledger.complete(ticket,100,20)
            with module.Ledger(private) as ledger:
                self.assertEqual(ledger.summary()['reserved_microusd'],4_915_200)
                with self.assertRaises(module.Blocked):ledger.reserve(100,'wiki')
        self.assertEqual(self.path.read_bytes(),before)
        with module.Ledger(self.path) as ledger:self.assertEqual(ledger.summary()['attempts'],8)

if __name__ == '__main__': unittest.main()
