import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  graphModuleVersion,
  serverLine,
  validateServerLine,
} from './falkordb-line-check.mjs';

test('finds graph module when it is not first', () => {
  const modules = [
    ['name', 'vectorset', 'ver', 100],
    ['name', 'graph', 'ver', 42205],
  ];
  assert.equal(graphModuleVersion(modules), 42205);
  assert.equal(serverLine(42205), '4');
});

test('finds 6.x graph module from Valkey module list', () => {
  const modules = [
    ['name', 'lua', 'ver', 100],
    ['name', 'graph', 'ver', 60201],
  ];
  assert.equal(graphModuleVersion(modules), 60201);
  assert.equal(serverLine(60201), '6');
});

test('finds the graph module in object-shaped Redis and Valkey replies', () => {
  for (const version of [42205, 60201]) {
    const modules = [{ name: 'other', ver: 1 }, { name: 'graph', ver: version, args: [] }];
    assert.equal(graphModuleVersion(modules), version);
  }
});

test('accepts digit-only string versions', () => {
  for (const [value, expected] of [['42205', 42205], ['60201', 60201]]) {
    assert.equal(graphModuleVersion([{ name: 'graph', ver: value }]), expected);
  }
});

test('rejects missing or malformed graph module versions', () => {
  for (const modules of [
    [],
    [{ name: 'graph' }],
    [{ name: 'graph', ver: null }],
    [{ name: 'graph', ver: 'not-a-version' }],
    [{ name: 'graph', ver: 0 }],
    [{ name: 'graph', ver: 4.2 }],
    [{ name: 'graph', ver: Number.MAX_SAFE_INTEGER + 1 }],
    [['name', 'graph']],
    [['name', 'graph', 'ver', '6.2.1']],
  ]) {
    assert.throws(() => graphModuleVersion(modules), /graph module/);
  }
  assert.throws(() => serverLine(50000), /unknown graph module version/);
  assert.throws(() => validateServerLine('other', []), /invalid server line/);
});

test('rejects a wrong server line', () => {
  const modules = [['name', 'graph', 'ver', 42205]];
  assert.equal(validateServerLine('4', modules), 42205);
  assert.throws(
    () => validateServerLine('6', modules),
    /wrong server line: expected 6, got 4/,
  );
});

test('fails instead of retrying forever when the server is unreachable', () => {
  const script = fileURLToPath(new URL('./falkordb-line-check.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '6', 'redis://127.0.0.1:1'], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.signal, null, 'the check was still running after 15 seconds');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ECONNREFUSED/);
});
