import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_LINES, FILE_LIMIT, PULL_REQUEST_LINES, changedFiles, run, serverLines } from './falkordb-lines.mjs';

test('tests both server lines for every trigger but a pull request', () => {
  for (const event of ['push', 'workflow_dispatch', 'workflow_call', 'schedule']) {
    assert.deepEqual(serverLines(event, ['README.md']), ALL_LINES, event);
  }
});

test('a pull request that changes no server-sensitive file tests the 6.x line only', () => {
  assert.deepEqual(PULL_REQUEST_LINES, [6]);
  assert.deepEqual(serverLines('pull_request', []), [6]);
  assert.deepEqual(serverLines('pull_request', ['app/components/Button.tsx', 'lib/utils.ts', 'docs/user-guide.md', 'app/api/chat/route.tsx']), [6]);
});

test('a pull request that changes a server-sensitive file tests both lines', () => {
  for (const file of [
    'lib/cypherErrors.ts',
    'lib/cypherDiagnostics.test.ts',
    'lib/falkordb-cypher/generated/CypherParser.ts',
    'lib/graphUpload.ts',
    'lib/readOnlyLoadCsv.ts',
    'lib/aclGetUser.ts',
    'lib/connectionInfo.ts',
    'lib/connectionRole.ts',
    '.github/scripts/coverage-gate.mjs',
    '.github/scripts/glob.mjs',
    'app/api/graph/[graph]/route.ts',
    'app/api/run-query.ts',
    'app/api/query-stream.ts',
    'lib/cypherErrors.smoke.ts',
    'app/api/auth/tokens/credentials/route.smoke.ts',
    'e2e/tests/graph.spec.ts',
    'playwright.config.ts',
    '.github/workflows/playwright.yml',
    '.github/scripts/falkordb-lines.mjs',
    'package.json',
    'package-lock.json',
    'Dockerfile',
    'docker/minio-tls/Caddyfile',
    'docker-entrypoint.sh',
  ]) {
    assert.deepEqual(serverLines('pull_request', ['README.md', file]), ALL_LINES, file);
  }
});

test('does not mistake a look-alike path for a server-sensitive one', () => {
  for (const file of ['lib/sub/cypherErrors.ts', 'desktop/package.json', 'mobile/package-lock.json', 'app/api/graphs.ts', 'docs/Dockerfile.md']) {
    assert.deepEqual(serverLines('pull_request', [file]), [6], file);
  }
});

test('tests both lines when GitHub could not list every changed file', () => {
  assert.deepEqual(serverLines('pull_request', ['README.md'], FILE_LIMIT), ALL_LINES);
  assert.deepEqual(serverLines('pull_request', ['README.md'], FILE_LIMIT - 1), [6]);
});

test('lists every page of a pull request\'s files, with renamed-from paths', async () => {
  const pages = [
    Array.from({ length: 100 }, (_, i) => ({ filename: `docs/${i}.md` })),
    [{ filename: 'lib/new.ts', previous_filename: 'lib/cypherOld.ts' }],
  ];
  const requests = [];
  const get = async (url, init) => {
    requests.push({ url, init });
    return { ok: true, json: async () => pages[requests.length - 1] };
  };
  const { files, count } = await changedFiles({ repo: 'o/r', pr: 7, token: 't', get });
  assert.equal(count, 101);
  assert.equal(files.length, 102);
  assert.ok(files.includes('lib/cypherOld.ts'));
  assert.equal(requests[1].url, 'https://api.github.com/repos/o/r/pulls/7/files?per_page=100&page=2');
  assert.equal(requests[0].init.headers.authorization, 'Bearer t');
  assert.deepEqual(serverLines('pull_request', files, count), ALL_LINES);
});

test('fails when GitHub refuses to list the files', async () => {
  const get = async () => ({ ok: false, status: 403 });
  await assert.rejects(changedFiles({ repo: 'o/r', pr: 7, token: 't', get }), /failed: 403/);
});

/** A fake `fetch` serving one page of pull request files, or an error status. */
const filesApi = (files, status = 200) => async () => ({ ok: status === 200, status, json: async () => files.map((filename) => ({ filename })) });

test('run writes the lines for a pull request from its changed files', async () => {
  for (const [files, expected] of [[['app/page.tsx'], [6]], [['lib/aclGetUser.ts'], [4, 6]]]) {
    const written = [];
    const lines = await run({
      env: { EVENT: 'pull_request', REPO: 'o/r', PR: '7', GH_TOKEN: 't', GITHUB_OUTPUT: '/out' },
      get: filesApi(files),
      write: (file, text) => written.push([file, text]),
      log: () => {},
    });
    assert.deepEqual(lines, expected);
    assert.deepEqual(written, [['/out', `lines=${JSON.stringify(expected)}\n`]]);
  }
});

test('run tests both lines for another trigger without listing files', async () => {
  const written = [];
  const lines = await run({
    env: { EVENT: 'push', GITHUB_OUTPUT: '/out' },
    get: async () => { throw new Error('must not list files'); },
    write: (file, text) => written.push(text),
    log: () => {},
  });
  assert.deepEqual(lines, ALL_LINES);
  assert.deepEqual(written, ['lines=[4,6]\n']);
});

test('run falls back to both lines, with a warning, when listing the files fails', async () => {
  const written = [];
  const logged = [];
  const lines = await run({
    env: { EVENT: 'pull_request', REPO: 'o/r', PR: '7', GH_TOKEN: 't', GITHUB_OUTPUT: '/out' },
    get: filesApi([], 502),
    write: (file, text) => written.push(text),
    log: (line) => logged.push(line),
  });
  assert.deepEqual(lines, ALL_LINES);
  assert.deepEqual(written, ['lines=[4,6]\n']);
  assert.match(logged[0], /^::warning::Listing the pull request's files failed: 502; testing both server lines$/);
});
