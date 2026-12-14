"""Plan validation against synthetic local source; no provider or service calls."""
import copy
import hashlib
from pathlib import Path
import tempfile
import unittest

from plan import PlanError, validate_plan


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / 'src').mkdir()
        self.raw = b'export const example = 1;\n'
        (self.root / 'src/example.ts').write_bytes(self.raw)
        self.entries = {'src/example.ts': {'sha256': hashlib.sha256(self.raw).hexdigest(), 'bytes': len(self.raw)}}
        self.plan = {'schema': 1, 'title': 'Synthetic wiki', 'description': 'Reviewed example',
                     'repo_notes': [{'content': 'Distinguish implementation from plans.'}],
                     'pages': [{'id': 'overview', 'title': 'Overview', 'purpose': 'Explain the entry point.',
                                'parent': None, 'files': ['src/example.ts']}]}

    def tearDown(self):
        self.temp.cleanup()

    def validate(self, plan=None):
        return validate_plan(plan or self.plan, self.root, self.entries)

    def test_exact_explicit_plan_retains_hierarchy_and_verified_context_sizes(self):
        child = {**self.plan['pages'][0], 'id': 'details', 'parent': 'overview'}
        self.plan['pages'].append(child)
        result = self.validate()
        self.assertEqual(result['page_count'], 2)
        self.assertEqual(result['pages'][1]['parent'], 'overview')
        self.assertGreater(result['pages'][0]['context_bytes'], len(self.raw))
        self.assertEqual(result['pages'][0]['coverage'], {'src/example.ts': 1})
        self.assertNotIn('source', repr(result))

    def test_more_than_thirteen_or_sixty_four_pages_are_not_silently_capped(self):
        self.plan['pages'] = [{**self.plan['pages'][0], 'id': 'page-' + str(i)} for i in range(80)]
        self.assertEqual(self.validate()['page_count'], 80)

    def test_duplicate_missing_and_cyclic_page_identities_fail(self):
        for pages in [
            [self.plan['pages'][0], self.plan['pages'][0]],
            [{**self.plan['pages'][0], 'parent': 'missing'}],
            [{**self.plan['pages'][0], 'parent': 'overview'}],
            [{**self.plan['pages'][0], 'parent': 'child'},
             {**self.plan['pages'][0], 'id': 'child', 'parent': 'overview'}],
        ]:
            with self.subTest(pages=pages), self.assertRaises(PlanError):
                self.validate({**self.plan, 'pages': pages})

    def test_extra_fields_type_confusion_and_empty_lists_fail(self):
        for altered in [dict(self.plan, extra=True), dict(self.plan, schema=True), dict(self.plan, pages=[]),
                        dict(self.plan, repo_notes=[{'content': 'Text', 'command': 'no'}]),
                        dict(self.plan, pages=[{**self.plan['pages'][0], 'files': [1]}])]:
            with self.subTest(plan=altered), self.assertRaises(PlanError):
                self.validate(altered)

    def test_exact_sources_cannot_escape_fetch_truncate_or_use_symlinks(self):
        (self.root / 'src/link.ts').symlink_to(self.root / 'src/example.ts')
        for paths in [['../secret'], ['.env'], ['src/*.ts'], ['missing.ts'], ['src/link.ts'],
                      ['src/example.ts', 'src/example.ts']]:
            changed = copy.deepcopy(self.plan)
            changed['pages'][0]['files'] = paths
            with self.subTest(paths=paths), self.assertRaises(PlanError):
                self.validate(changed)
        (self.root / 'src/example.ts').write_text('different source\n')
        with self.assertRaises(PlanError):
            self.validate()

    def test_complete_numbered_context_must_fit_without_truncation(self):
        raw = b'x\n' * 15000
        (self.root / 'src/example.ts').write_bytes(raw)
        self.entries['src/example.ts'] = {'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)}
        with self.assertRaises(PlanError):
            self.validate()


if __name__ == '__main__':
    unittest.main()
