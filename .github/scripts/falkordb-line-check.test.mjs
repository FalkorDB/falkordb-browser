import test from 'node:test';
import assert from 'node:assert/strict';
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
