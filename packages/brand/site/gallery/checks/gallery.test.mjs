import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalog } from '../src/catalog.js';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('the complete catalogue has unique, local, existing examples', async () => {
  assert.equal(catalog.length, 66);
  assert.equal(new Set(catalog.map(component => component.id)).size, 66);
  assert.equal(catalog.filter(component => component.custom).length, 44);
  for (const component of catalog) {
    const path = component.load.toString().match(/import\("(.+?)"\)/)?.[1];
    assert(path?.startsWith('./'), `Nonlocal example for ${component.id}`);
    assert((await read(`../src/${path}`)).includes('<'), `Empty example for ${component.id}`);
  }
});

function verifyUpstream(file, bytes) {
  let source = bytes.toString('utf8');
  for (const { from, to } of [...(file.adaptations ?? [])].reverse()) {
    assert(from && to && from !== to, `Invalid adaptation: ${file.path}`);
    assert(source.includes(to), `Missing adaptation: ${file.path}`);
    source = source.replaceAll(to, from);
  }
  assert.equal(createHash('sha256').update(source).digest('hex'), file.sha256, file.path);
  for (const { from, to } of file.adaptations ?? []) source = source.replaceAll(from, to);
  assert.deepEqual(Buffer.from(source), bytes, `Incomplete adaptation: ${file.path}`);
}

test('all copied shadcn inputs match their pinned upstream and recorded adaptations', async () => {
  const manifest = JSON.parse(await read('../upstream.json'));
  const files = [];
  for (const folder of ['src/lib/registry', 'src/primitives']) {
    const root = fileURLToPath(new URL(`../${folder}`, import.meta.url));
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    files.push(...entries.filter(entry => !entry.isDirectory())
      .map(entry => `${folder}/${relative(root, join(entry.parentPath, entry.name))}`));
  }
  files.push(...['shadcn', 'style-vega', 'typeset'].map(name => `../../src/adapters/${name}.css`));
  assert.deepEqual(manifest.files.map(file => file.path).sort(), files.sort());
  for (const file of manifest.files) {
    const expectedPath = file.path.startsWith('src/lib/registry/')
      ? `docs/${file.path}`
      : file.path.startsWith('src/primitives/')
        ? file.path.replace('src/primitives/', 'packages/primitives/src/lib/')
        : {
            '../../src/adapters/shadcn.css': 'packages/cli/src/tailwind.css',
            '../../src/adapters/style-vega.css': 'docs/src/lib/registry/styles/style-vega.css',
            '../../src/adapters/typeset.css': 'docs/src/lib/styles/typeset.css',
          }[file.path];
    assert.equal(file.upstreamPath, expectedPath, file.path);
    verifyUpstream(file, await readFile(new URL(`../${file.path}`, import.meta.url)));
  }
});

test('unrecorded changes to each copied source category fail the upstream check', async () => {
  const manifest = JSON.parse(await read('../upstream.json'));
  const paths = [
    'src/lib/registry/ui/button/button.svelte',
    'src/primitives/questionnaire/questionnaire.svelte.ts',
    'src/lib/registry/examples/avatar-size.svelte',
    '../../src/adapters/style-vega.css',
  ];
  for (const path of paths) {
    const file = manifest.files.find(file => file.path === path);
    const bytes = await readFile(new URL(`../${path}`, import.meta.url));
    verifyUpstream(file, bytes);
    assert.throws(() => verifyUpstream(file, Buffer.concat([bytes, Buffer.from('\n')])), { name: 'AssertionError' }, path);
  }
});

test('partially reverted repeated adaptations fail the upstream check', async () => {
  const manifest = JSON.parse(await read('../upstream.json'));
  const file = manifest.files.find(file => file.path === 'src/primitives/questionnaire/questionnaire.svelte.ts');
  const source = await read(`../${file.path}`);
  const { from, to } = file.adaptations[0];
  const partiallyReverted = source.replace(to, from);
  assert(partiallyReverted.includes(to), 'Another adapted import must remain');
  assert.throws(() => verifyUpstream(file, Buffer.from(partiallyReverted)), { name: 'AssertionError' });
});

test('syntax fixtures round-trip and use contract role variables', async () => {
  const { fixtures, samples } = JSON.parse(await read('../src/syntax-samples.json'));
  const contract = JSON.parse(await read('../../../dist/contract.json'));
  const variables = new Set(contract.tokens.map(token => token.cssVariable).filter(Boolean));
  assert.equal(fixtures.length, 5);
  for (const fixture of fixtures) {
    assert.equal(samples[fixture.id].map(line => line.map(token => token.content).join('')).join('\n'), fixture.code);
    for (const token of samples[fixture.id].flat()) {
      const variable = token.style.match(/^color:var\((--syntax-[a-z-]+)\)$/)?.[1];
      assert(variables.has(variable), `Invalid syntax role: ${token.style}`);
    }
  }
});
