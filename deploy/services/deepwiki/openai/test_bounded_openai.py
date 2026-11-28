import asyncio
import importlib.util
import json
import multiprocessing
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
