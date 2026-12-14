import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const pidFile = process.argv[2];
if (!pidFile) throw new Error('Expected the test server PID file');
const value = (await readFile(pidFile, 'utf8')).trim();
if (!/^[1-9]\d*$/.test(value) || Number(value) <= 1) throw new Error('Invalid test server PID');
const pid = Number(value);

try {
  process.kill(pid, 'SIGTERM');
} catch (error) {
  if (error.code === 'ESRCH') process.exit(0);
  throw error;
}
const deadline = Date.now() + 60_000;
while (true) {
  let stat;
  try {
    stat = await readFile(`/proc/${pid}/stat`, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') break;
    throw error;
  }
  if (stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z') break;
  if (Date.now() >= deadline) throw new Error(`Test server ${pid} did not stop`);
  await delay(100);
}
