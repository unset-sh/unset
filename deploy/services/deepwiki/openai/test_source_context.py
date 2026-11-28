"""Synthetic source-boundary regressions; no repository secrets or model calls."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

import source_context as source
import snapshot


class SourceContextTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / 'src').mkdir()
        (self.root / 'src/a.ts').write_text('export const a = 1;\nexport const b = 2;\n')

    def tearDown(self):
        self.temp.cleanup()

    def test_explicit_files_are_included_with_real_line_numbers(self):
        context, coverage = source.page_context(self.root, ['src/a.ts'])
        self.assertIn('1: export const a = 1;', context)
        self.assertIn('2: export const b = 2;', context)
        self.assertEqual(coverage, {'src/a.ts': 2})

    def test_structure_inventory_exposes_exact_page_cost_and_limits(self):
        data=(self.root/'src/a.ts').read_bytes()
        entries={'src/a.ts':{'sha256':hashlib.sha256(data).hexdigest(),'bytes':len(data)}}
        record=json.loads(source.structure_inventory(self.root,entries))
        context,_=source.page_context(self.root,['src/a.ts'],entries)
        self.assertEqual(record['context_bytes'],len(context.encode('utf-8')))
        self.assertTrue(record['page_eligible'])
        for value in ['13','1–40','96000','80000','32768','not the complete repository']:
            self.assertIn(value,source.structure_limits())

    def test_paths_cannot_escape_or_use_secrets_or_vendor(self):
        for path in ['../outside.ts', '/etc/passwd', 'src/../a.ts', 'src\\a.ts', '.env',
                     'a/.env.local', '.agents/vendor/a.md', 'node_modules/a.ts', 'a/private.pem', 'src/a\n.ts']:
            with self.subTest(path=path), self.assertRaises(source.SourceError):
                source.safe_relative(path)

    def test_symlink_file_and_parent_are_rejected(self):
        (self.root / 'src/link.ts').symlink_to(self.root / 'src/a.ts')
        (self.root / 'linked').symlink_to(self.root / 'src', target_is_directory=True)
        for path in ['src/link.ts', 'linked/a.ts']:
            with self.assertRaises(source.SourceError):
                source.page_context(self.root, [path])

    def test_missing_empty_and_oversized_sources_fail(self):
        (self.root / 'src/empty.ts').write_text('')
        (self.root / 'src/large.ts').write_text('x' * (source.MAX_CONTEXT_BYTES + 1))
        for paths in [[], ['missing.ts'], ['src/empty.ts'], ['src/large.ts']]:
            with self.assertRaises(source.SourceError):
                source.page_context(self.root, paths)

    def test_manifest_disallows_unlisted_or_changed_source(self):
        data = (self.root / 'src/a.ts').read_bytes()
        entries = {'src/a.ts': {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}}
        source.page_context(self.root, ['src/a.ts'], entries)
        (self.root / 'src/a.ts').write_text('changed')
        with self.assertRaises(source.SourceError): source.page_context(self.root, ['src/a.ts'], entries)
        with self.assertRaises(source.SourceError): source.page_context(self.root, ['other.ts'], entries)

    def test_prompt_never_claims_search_or_missing_files_are_available(self):
        prompt = source.page_prompt('Overview', {'src/a.ts': 2}, 'en')
        self.assertNotIn('AT LEAST 5', prompt)
        self.assertIn('only the supplied', prompt)
        self.assertIn('src/a.ts:1-2', prompt)

    def test_citation_range_and_file_must_be_supplied(self):
        source.validate_citations('Uses [src/a.ts:1-2]()', {'src/a.ts': 2})
        for content in ['[src/a.ts:3]()', '[other.ts:1]()', 'No source citation']:
            with self.assertRaises(source.SourceError): source.validate_citations(content, {'src/a.ts': 2})

    def test_citation_destinations_are_resolved_only_by_trusted_postprocessor(self):
        for destination in ['https://example.invalid/wrong', 'javascript:alert(1)', '/other/file', ' ']:
            with self.assertRaises(source.SourceError):
                source.validate_citations('[src/a.ts:1](' + destination + ')', {'src/a.ts': 2})

    def test_dynamic_route_citations_normalize_escaped_and_plain_brackets(self):
        path = 'src/routes/[handle]/+page.svelte'
        for label in [path, path.replace('[', '\\[').replace(']', '\\]')]:
            self.assertEqual(source.validate_citations('[' + label + ':1-2]()', {path: 2}), '[' + path + ':1-2]()')

    def test_authorization_model_and_build_ignore_rules_are_selected(self):
        for path in ['packages/access/model/fga.mod', 'packages/access/model/core.fga', '.dockerignore', 'apps/api/Dockerfile.dockerignore']:
            self.assertTrue(snapshot.selected(path), path)
        self.assertFalse(snapshot.selected('packages/brand/unrelated.fga'))

    def test_snapshot_export_excludes_secrets_symlinks_generated_and_vendor(self):
        data=b'export const value = 1;\n'
        blob=hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
        names=['apps/api/src/main.ts','.env','.agents/vendor/skill.md','apps/web/src/lib/components/ui/button.svelte',
               'packages/brand/site/gallery/a.ts','node_modules/a.ts','apps/api/build/a.js']
        records=[('100644',blob,p) for p in names]+[('120000',blob,'apps/api/src/link.ts'),('160000',blob,'packages/db/submodule')]
        output=self.root/'snapshot'
        summary=snapshot.materialize(records,lambda _:data,'a'*40,output)
        self.assertEqual(summary['files'],1)
        approval,entries=source.load_approval(output/'approval.json')
        self.assertEqual(list(entries),['apps/api/src/main.ts'])
        self.assertEqual(approval['budget_microusd'],10_000_000)
        self.assertEqual(approval['max_attempts'],15)
        source.verify_snapshot(output/'files',entries)
        (output/'files'/'extra.ts').write_text('unlisted')
        with self.assertRaises(source.SourceError):source.verify_snapshot(output/'files',entries)

    def test_snapshot_manifest_or_approval_tampering_is_rejected(self):
        data=b'export const value = 1;\n';blob=hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
        output=self.root/'snapshot'
        snapshot.materialize([('100644',blob,'apps/api/src/main.ts')],lambda _:data,'a'*40,output)
        path=output/'approval.json';approval=json.loads(path.read_text());approval['budget_microusd']=20_000_000
        path.chmod(0o600);path.write_text(json.dumps(approval))
        with self.assertRaises(source.SourceError):source.load_approval(path)
        approval['budget_microusd']=10_000_000;path.write_text(json.dumps(approval))
        manifest=output/'snapshot-manifest.json';manifest.chmod(0o600);manifest.write_text('{}')
        with self.assertRaises(source.SourceError):source.load_approval(path)

    def test_public_readable_policy_is_rejected(self):
        data=b'export const value = 1;\n';blob=hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
        output=self.root/'snapshot'
        snapshot.materialize([('100644',blob,'apps/api/src/main.ts')],lambda _:data,'a'*40,output)
        path=output/'approval.json';path.chmod(0o644)
        with self.assertRaises(source.SourceError):source.load_approval(path)


if __name__ == '__main__': unittest.main()
