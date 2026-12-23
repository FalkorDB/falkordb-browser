import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';

const workflows = [
  ['nextjs.yml', 1],
  ['daily-security-scan.yml', 1],
  ['release-image.yml', 1],
  ['playwright.yml', 2],
];

function assertCachedBuilds(workflow, count, file) {
  const jobs = load(workflow).jobs;
  const builds = Object.values(jobs).flatMap((job) => job.steps ?? [])
    .filter((step) => step.uses?.startsWith('docker/build-push-action@'));
  assert.equal(builds.length, count, `${file}: expected Docker build steps`);
  for (const build of builds) {
    assert.equal(build.with?.['no-cache-filters'], 'base,runner', `${file}: base and runner must not be cached`);
  }
}

test('cached Docker builds rerun the Alpine package upgrade stage', () => {
  const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /^FROM \S+ AS base\b(?:(?!^FROM\b)[\s\S])*?^RUN apk upgrade --no-cache --available/m);
  assert.match(dockerfile, /FROM base AS runner/);

  for (const [file, count] of workflows) {
    const workflow = readFileSync(new URL(`../workflows/${file}`, import.meta.url), 'utf8');
    assertCachedBuilds(workflow, count, file);
  }
});

test('a cache filter inside build-args is not a build action input', () => {
  const workflow = readFileSync(new URL('../workflows/release-image.yml', import.meta.url), 'utf8');
  const misplaced = workflow.replace(
    '            CYPHER_VERSION=${{ env.CYPHER_VERSION }}\n          no-cache-filters: base,runner',
    '            CYPHER_VERSION=${{ env.CYPHER_VERSION }}\n            no-cache-filters: base,runner',
  );
  assert.notEqual(misplaced, workflow);
  assert.throws(() => assertCachedBuilds(misplaced, 1, 'release-image.yml'));
});

test('package diagnostic warns on no matches and fails on apk errors', () => {
  const workflow = load(readFileSync(new URL('../workflows/nextjs.yml', import.meta.url), 'utf8'));
  const diagnostic = workflow.jobs['security-scan'].steps.find((step) => step.name === 'Show installed Alpine package versions').run;
  // The real grep's absolute path, found before the stubs shadow it: not every system has
  // /bin/grep (NixOS), and `command -v` could return a shell function's bare name.
  const grep = process.env.PATH.split(path.delimiter)
    .filter((dir) => path.isAbsolute(dir))
    .map((dir) => path.join(dir, 'grep'))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK);
        return statSync(file).isFile();
      } catch {
        return false;
      }
    });
  assert.ok(grep, 'grep is on PATH');
  const dir = mkdtempSync(path.join(tmpdir(), 'docker-package-diagnostic-'));
  try {
    writeFileSync(path.join(dir, 'docker'), '#!/bin/sh\nshift 5\nexec /bin/sh "$@"\n', { mode: 0o755 });
    writeFileSync(path.join(dir, 'cat'), '#!/bin/sh\necho 3.23.8\n', { mode: 0o755 });
    writeFileSync(path.join(dir, 'apk'), '#!/bin/sh\nprintf "%s\\n" "$APK_OUTPUT"\nexit "${APK_STATUS:-0}"\n', { mode: 0o755 });
    writeFileSync(path.join(dir, 'grep'), `#!/bin/sh\nif [ -n "$GREP_STATUS" ]; then exit "$GREP_STATUS"; fi\nexec "$REAL_GREP" "$@"\n`, { mode: 0o755 });
    // Without exported bash functions, which would shadow the stubs when sh is bash.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('BASH_FUNC_')));
    const env = { ...inherited, PATH: `${dir}:${process.env.PATH}`, REAL_GREP: grep };
    const run = (extra) => spawnSync('sh', ['-e', '-c', diagnostic], { encoding: 'utf8', env: { ...env, ...extra } });
    const matched = run({ APK_OUTPUT: 'busybox-1.37.0-r31 x86_64 [installed]' });
    assert.equal(matched.status, 0);
    assert.match(matched.stdout, /busybox-1\.37\.0-r31/);
    const missing = run({ APK_OUTPUT: 'unrelated-package' });
    assert.equal(missing.status, 0);
    assert.match(missing.stderr, /warn/i);
    const failed = run({ APK_STATUS: '2' });
    assert.equal(failed.status, 2);
    const grepFailed = run({ GREP_STATUS: '2' });
    assert.equal(grepFailed.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
