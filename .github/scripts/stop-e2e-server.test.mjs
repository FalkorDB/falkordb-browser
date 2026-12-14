import { spawn, execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const execFileAsync = promisify(execFile);
const script = fileURLToPath(new URL('./stop-e2e-server.mjs', import.meta.url));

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
    await writeFile(pidFile, '1');
    await assert.rejects(execFileAsync(process.execPath, [script, pidFile]), /Invalid test server PID/);
    await assert.rejects(execFileAsync(process.execPath, [script]), /Expected the test server PID file/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const code of ['ESRCH', 'EPERM']) {
  test(`handles ${code} when signalling the server`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'e2e-server-'));
    try {
      const pidFile = join(dir, 'server.pid');
      const preload = join(dir, 'preload.mjs');
      await writeFile(pidFile, '12345');
      await writeFile(preload, `
        process.kill = () => {
          const error = new Error('injected ${code}');
          error.code = '${code}';
          throw error;
        };
      `);
      const command = execFileAsync(process.execPath, ['--import', preload, script, pidFile]);
      if (code === 'ESRCH') await command;
      else await assert.rejects(command, /injected EPERM/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

for (const state of ['Z', 'S']) {
  test(`handles ${state === 'Z' ? 'a zombie process' : 'a server exceeding the deadline'}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'e2e-server-'));
    try {
      const pidFile = join(dir, 'server.pid');
      const preload = join(dir, 'preload.mjs');
      await writeFile(pidFile, '12345');
      await writeFile(preload, `
        import fs from 'node:fs/promises';
        import { syncBuiltinESMExports } from 'node:module';
        const readFile = fs.readFile;
        fs.readFile = async (path, ...args) =>
          path === '/proc/12345/stat' ? '12345 (next-server) ${state} 0' : readFile(path, ...args);
        syncBuiltinESMExports();
        process.kill = () => true;
        let now = 0;
        Date.now = () => { const result = now; now += 60_000; return result; };
      `);
      const command = execFileAsync(process.execPath, ['--import', preload, script, pidFile]);
      if (state === 'Z') await command;
      else await assert.rejects(command, /Test server 12345 did not stop/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

for (const code of ['ESRCH', 'ENOENT', 'EACCES']) {
  test(`handles ${code} while reading the stopped server's process status`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'e2e-server-'));
    const target = await startServer(join(dir, 'target'));
    try {
      const pidFile = join(dir, 'server.pid');
      const preload = join(dir, 'preload.mjs');
      await writeFile(pidFile, String(target.pid));
      await writeFile(preload, `
        import fs from 'node:fs/promises';
        import { syncBuiltinESMExports } from 'node:module';
        const readFile = fs.readFile;
        fs.readFile = async (path, ...args) => {
          if (path === '/proc/${target.pid}/stat') {
            const error = new Error('injected process status error');
            error.code = '${code}';
            throw error;
          }
          return readFile(path, ...args);
        };
        syncBuiltinESMExports();
      `);
      const command = execFileAsync(process.execPath, ['--import', preload, script, pidFile]);
      if (code === 'EACCES') {
        await assert.rejects(command, /EACCES|injected process status error/);
      } else {
        await command;
      }
    } finally {
      if (target.exitCode === null && target.signalCode === null) {
        target.kill('SIGTERM');
        await new Promise(resolve => target.once('exit', resolve));
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
}
