// Chooses the FalkorDB server lines the Playwright workflow tests. A pull request
// tests the 6.x line only, unless it changes code whose behavior can differ on the
// 4.x line; a push (staging, main) and every other trigger test both. Run by the
// workflow's `decide` job, which writes `lines=<JSON array>` to GITHUB_OUTPUT.
// coverage-gate.mjs applies this same policy from the trusted default branch, so a
// pull request that edits this file (or the gate) cannot excuse its own 4.x run.
// Environment: EVENT, REPO (owner/name), PR (number), GH_TOKEN, GITHUB_OUTPUT.

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { globToRegExp } from './glob.mjs';

export const ALL_LINES = [4, 6];
export const PULL_REQUEST_LINES = [6];

// Changes that can behave differently on the 4.x server, or that the 4.x run
// itself tests: Cypher error, diagnostic and grammar handling, LOAD CSV error
// patterns, the read-only LOAD CSV check, ACL and INFO replies, the query routes, server-backed tests, the
// database driver, the Docker image the docker smoke test builds, and this policy.
// A pull request touching any of them tests both lines.
export const BOTH_LINES_PATHS = [
  'lib/cypher*',
  'lib/falkordb-cypher/**',
  'lib/graphUpload.ts',
  'lib/readOnlyLoadCsv.ts',
  'lib/aclGetUser.ts',
  'lib/connectionInfo.ts',
  'lib/connectionRole.ts',
  'app/api/graph/**',
  'app/api/run-query.ts',
  'app/api/query-stream.ts',
  '**/*.smoke.ts',
  'e2e/**',
  'playwright.config.ts',
  '.github/workflows/playwright.yml',
  '.github/scripts/falkordb-*',
  '.github/scripts/coverage-gate.mjs',
  '.github/scripts/glob.mjs',
  'package.json',
  'package-lock.json',
  'Dockerfile',
  'docker/**',
  'docker-entrypoint.sh',
];

// GitHub lists at most 3,000 files of a pull request; past that, a listed-out
// change could be one that needs both lines.
export const FILE_LIMIT = 3000;

const BOTH_LINES = BOTH_LINES_PATHS.map(globToRegExp);

/** The server lines to test, from the trigger and the files it changed (`count`: how many GitHub listed). */
export function serverLines(event, files, count = files.length) {
  if (event !== 'pull_request' || count >= FILE_LIMIT) return ALL_LINES;
  return files.some((file) => BOTH_LINES.some((re) => re.test(file))) ? ALL_LINES : PULL_REQUEST_LINES;
}

/** A pull request's changed paths (renames' old paths too) and how many files GitHub listed. */
export async function changedFiles({ repo, pr, token, get = fetch }) {
  const files = [];
  let count = 0;
  for (let page = 1; ; page += 1) {
    const response = await get(`https://api.github.com/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`, {
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`Listing the pull request's files failed: ${response.status}`);
    const batch = await response.json();
    count += batch.length;
    files.push(...batch.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean)));
    if (batch.length < 100) return { files, count };
  }
}

/** Chooses the lines for the trigger in `env` and writes them as a step output. */
export async function run({ env, get = fetch, write = appendFileSync, log = console.log }) {
  let lines = ALL_LINES;
  if (env.EVENT === 'pull_request') {
    try {
      const { files, count } = await changedFiles({ repo: env.REPO, pr: env.PR, token: env.GH_TOKEN, get });
      lines = serverLines(env.EVENT, files, count);
    } catch (error) {
      // Testing more is the safe failure: both lines still give a full verdict.
      log(`::warning::${error.message}; testing both server lines`);
    }
  }
  log(`Server lines: ${lines.join(', ')}`);
  write(env.GITHUB_OUTPUT, `lines=${JSON.stringify(lines)}\n`);
  return lines;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run({ env: process.env });
}
