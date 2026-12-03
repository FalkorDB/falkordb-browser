import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflows = [
  ['nextjs.yml', 1],
  ['daily-security-scan.yml', 1],
  ['release-image.yml', 1],
  ['playwright.yml', 2],
];

test('cached Docker builds rerun the Alpine package upgrade stage', () => {
  const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /^FROM \S+ AS base\b(?:(?!^FROM\b)[\s\S])*?^RUN apk upgrade --no-cache --available/m);
  assert.match(dockerfile, /FROM base AS runner/);

  for (const [file, count] of workflows) {
    const workflow = readFileSync(new URL(`../workflows/${file}`, import.meta.url), 'utf8');
    const builds = [...workflow.matchAll(/uses: docker\/build-push-action@[^\n]+\n([\s\S]*?)(?=\n      - |\n  [\w-]+:|\s*$)/g)];
    assert.equal(builds.length, count, `${file}: expected Docker build steps`);
    for (const [, build] of builds) {
      assert.match(build, /^\s+no-cache-filters: base,runner\s*$/m, `${file}: base and runner must not be cached`);
    }
  }
});
