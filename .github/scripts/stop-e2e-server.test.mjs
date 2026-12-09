import { spawn, execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const execFileAsync = promisify(execFile);
const script = new URL('./stop-e2e-server.mjs', import.meta.url).pathname;

function startServer(marker) {
  const child = spawn(process.execPath, ['-e', `
    process.title = 'next-server fixture';
    process.on('SIGTERM', () => {
      require('node:fs').writeFileSync(process.argv[1], 'stopped');
      process.exit(0);
    });
    process.stdout.write('ready');
    setInterval(() => {}, 1000);
  `, marker], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.once('data', () => resolve(child));
  });
}

test('stops only the server recorded in the PID file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-server-'));
  const target = await startServer(join(dir, 'target'));
  const unrelated = await startServer(join(dir, 'unrelated'));
  try {
    const pidFile = join(dir, 'server.pid');
    await writeFile(pidFile, String(target.pid));
    await execFileAsync(process.execPath, [script, pidFile]);
    assert.equal(await readFile(join(dir, 'target'), 'utf8'), 'stopped');
    assert.equal(unrelated.exitCode, null);
    assert.equal(unrelated.signalCode, null);
  } finally {
    if (target.exitCode === null && target.signalCode === null) target.kill('SIGTERM');
    if (unrelated.exitCode === null && unrelated.signalCode === null) unrelated.kill('SIGTERM');
    await Promise.all([
      target.exitCode === null && target.signalCode === null ? new Promise(resolve => target.once('exit', resolve)) : undefined,
      unrelated.exitCode === null && unrelated.signalCode === null ? new Promise(resolve => unrelated.once('exit', resolve)) : undefined,
    ]);
    await rm(dir, { recursive: true, force: true });
  }
});

test('reports a missing or invalid PID file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-server-'));
  try {
    const pidFile = join(dir, 'server.pid');
    await assert.rejects(execFileAsync(process.execPath, [script, pidFile]));
    await writeFile(pidFile, 'not-a-pid');
    await assert.rejects(execFileAsync(process.execPath, [script, pidFile]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
