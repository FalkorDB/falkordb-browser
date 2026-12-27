import { createClient } from '@redis/client';
import { pathToFileURL } from 'node:url';

export function graphModuleVersion(modules) {
  for (const entry of modules) {
    const nameIndex = Array.isArray(entry) ? entry.indexOf('name') : -1;
    const versionIndex = Array.isArray(entry) ? entry.indexOf('ver') : -1;
    const name = Array.isArray(entry) ? (nameIndex < 0 ? undefined : entry[nameIndex + 1]) : entry?.name;
    const value = Array.isArray(entry) ? (versionIndex < 0 ? undefined : entry[versionIndex + 1]) : entry?.ver;
    if (name !== 'graph') continue;
    const validValue = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value));
    const version = validValue ? Number(value) : NaN;
    if (Number.isSafeInteger(version) && version > 0) return version;
    throw new Error('MODULE LIST contained an invalid graph module version');
  }
  throw new Error('MODULE LIST did not contain a graph module');
}

export function serverLine(version) {
  if (version >= 40000 && version < 50000) return '4';
  if (version >= 60000 && version < 70000) return '6';
  throw new Error(`unknown graph module version: ${version}`);
}

export function validateServerLine(expected, modules) {
  if (!['4', '6'].includes(expected)) throw new Error(`invalid server line: ${expected}`);
  const version = graphModuleVersion(modules);
  const actual = serverLine(version);
  if (actual !== expected) {
    throw new Error(`wrong server line: expected ${expected}, got ${actual} (graph module ${version})`);
  }
  return version;
}

async function main() {
  const [expected, url = 'redis://localhost:6379'] = process.argv.slice(2);
  // A one-shot check: fail on an unreachable server instead of reconnecting forever.
  const client = createClient({ url, socket: { reconnectStrategy: false, connectTimeout: 10_000 } });
  client.on('error', (error) => console.error(error));
  await client.connect();
  try {
    const modules = await client.sendCommand(['MODULE', 'LIST']);
    const version = validateServerLine(expected, modules);
    console.log(`FalkorDB under test: graph module ${version}, server line ${serverLine(version)}.x`);
  } finally {
    await client.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
