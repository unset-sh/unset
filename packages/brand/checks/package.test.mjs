import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { readJson, root } from './repo.mjs';

const pkg = readJson('package.json');
test('identity and licence are retained, and the package is never published', () => {
  assert.equal(pkg.name, '@unset-sh/brand');
  assert.equal(pkg.private, true);
  assert.equal(pkg.publishConfig, undefined);
  assert.equal(pkg.license, '(AGPL-3.0-only AND OFL-1.1 AND LicenseRef-unset-sh-brand-assets)');
});
test('consumers install no runtime dependencies or lifecycle hooks', () => {
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies', 'bin', 'engines']) {
    assert.equal(pkg[field], undefined, field);
  }
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'postpack', 'prepublish', 'prepublishOnly']) {
    assert.equal(pkg.scripts[hook], undefined, hook);
  }
  for (const version of Object.values(pkg.devDependencies)) assert.match(version, /^(?:\d+\.\d+\.\d+(?:-[\w.]+)?|catalog:)$/);
});
test('public exports resolve without any website or tooling imports', async () => {
  for (const [name, path] of Object.entries(pkg.exports)) {
    assert(!/site|scripts|node_modules/.test(path), name);
    assert(existsSync(new URL(path.replace(/\*$/, ''), root)), name);
  }
  const { default: contract } = await import('@unset-sh/brand/contract.json', { with: { type: 'json' } });
  const { default: resolved } = await import('@unset-sh/brand/resolved.json', { with: { type: 'json' } });
  assert.equal(contract.version, pkg.version);
  assert.equal(Object.keys(resolved.themes.dark).length, contract.tokens.length);
});
test('the system theme takes the light values only when the device prefers light', () => {
  const css = readFileSync(new URL('../dist/tokens.css', import.meta.url), 'utf8');
  const light = css.match(/:root\[data-theme="light"\] \{([^}]*)\}/)?.[1];
  const system = css.match(/@media \(prefers-color-scheme: light\) \{\n:root\[data-theme="system"\] \{([^}]*)\}\n\}/)?.[1];
  assert.ok(light && system);
  assert.equal(system, light);
});
