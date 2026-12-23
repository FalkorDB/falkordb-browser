// The coverage gate: posts coverage/project (the whole codebase) and
// coverage/patch (the lines a pull request changes) to a commit, each a pass
// at TARGET% or more, once every coverage workflow the commit triggers has
// finished and Codecov has processed every upload. Until then it posts them
// as pending. Branch protection requires both.
//
// Codecov's own statuses cannot be the gate: on a pull request they are
// posted as soon as the pull request changes, from whatever was uploaded by
// then plus flags carried forward from an earlier commit, and Codecov cannot
// see GitHub Actions jobs to wait for them.
//
// Run by the Coverage status workflow (workflow_run), from the default
// branch. Environment: GITHUB_REPOSITORY, GH_TOKEN, SHA, EVENT (push or
// pull_request), BRANCH (the pushed branch, or the pull request's head
// branch), HEAD_OWNER (the owner of the repository that branch is in), PR
// (the pull request's number, when GitHub gives it), TARGET (85 by default).
// DRY_RUN prints the statuses instead of posting them.

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const GITHUB = 'https://api.github.com';
const CODECOV = 'https://api.codecov.io/api/v2/github';

// The e2e coverage steps of a Playwright job, after the step that runs its tests.
const E2E_STEPS = ['Stop the server', 'Build the e2e coverage report'];

// The workflows that upload coverage: the file that defines when each runs,
// the Codecov flags it uploads, and the jobs that make those uploads. Each
// job (by the name GitHub gives it) names its upload (the codecov-action
// `name`) and the steps that produce its coverage: the tests and the report.
// Only these count: another job or step failing (an installer, an APK, a
// security scan) leaves the coverage complete. coverage-gate.test.mjs checks
// these names against the workflow files.
export const COVERAGE_WORKFLOWS = {
  Build: {
    file: '.github/workflows/nextjs.yml',
    flags: ['unit', 'smoke'],
    jobs: {
      build: { upload: 'unit', steps: ['Run unit tests with coverage', 'Build the unit coverage report'] },
      'smoke-tests': { upload: 'smoke', steps: ['Run smoke tests against FalkorDB', 'Build the smoke coverage report'] },
    },
  },
  'Playwright Tests': {
    file: '.github/workflows/playwright.yml',
    flags: ['e2e'],
    jobs: {
      ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`Run tests (shard ${n}/6)`, {
        upload: `e2e-shard-${n}`, steps: [`Run Playwright tests (shard ${n} of 6)`, ...E2E_STEPS],
      }])),
      'Run stateless tests': { upload: 'e2e-stateless', steps: ['Run stateless tests', ...E2E_STEPS] },
      'Run TLS tests': { upload: 'e2e-tls', steps: ['Run TLS tests', ...E2E_STEPS] },
      'Run cluster tests': { upload: 'e2e-cluster', steps: ['Run cluster tests', ...E2E_STEPS] },
      'Run smoke tests against local docker build': {
        upload: 'e2e-docker',
        steps: ['Record existing docker smoke tests', 'Collect docker coverage and exact build artifacts'],
      },
    },
  },
  'Desktop app': {
    file: '.github/workflows/desktop.yml',
    flags: ['desktop'],
    jobs: {
      'build (ubuntu-latest)': { upload: 'desktop', steps: ['Run desktop tests', 'Build the desktop coverage report'] },
    },
  },
  'Mobile app': {
    file: '.github/workflows/mobile.yml',
    flags: ['mobile'],
    jobs: {
      android: { upload: 'mobile', steps: ['Run tests', 'Build the mobile coverage report'] },
    },
  },
};

const MATRIX_SMOKE = Object.fromEntries([4, 6].map((line) => [`Smoke tests (FalkorDB ${line}.x)`, {
  upload: `smoke-${line}x`, steps: ['Run smoke tests against FalkorDB', 'Build the smoke coverage report'],
}]));
export const MATRIX_PLAYWRIGHT = {
  ...MATRIX_SMOKE,
  ...Object.fromEntries([4, 6].flatMap((line) => [
    ...[1, 2, 3, 4, 5, 6].map((n) => [`Run tests (FalkorDB ${line}.x, shard ${n}/6)`, {
      upload: `e2e-${line}x-shard-${n}`, steps: [`Run Playwright tests (shard ${n} of 6)`, ...E2E_STEPS],
    }]),
    ...['stateless', 'TLS', 'cluster'].map((type) => [`Run ${type} tests (FalkorDB ${line}.x)`, {
      upload: `e2e-${line}x-${type.toLowerCase()}`, steps: [`Run ${type} tests`, ...E2E_STEPS],
    }]),
    [`Run smoke tests against local docker build (FalkorDB ${line}.x)`, {
      upload: `e2e-${line}x-docker`, steps: ['Record existing docker smoke tests', 'Collect docker coverage and exact build artifacts'],
    }],
  ])),
};

// The 4.x server line's own flags. A pull request that tests the 6.x line only
// (falkordb-lines.mjs) has no 4.x jobs, and carries these forward from its base.
export const LINE4_FLAGS = ['e2e-4x', 'smoke-4x'];
export const MATRIX_PLAYWRIGHT_6X = Object.fromEntries(Object.entries(MATRIX_PLAYWRIGHT)
  .filter(([name]) => !name.includes('(FalkorDB 4.x')));

/**
 * Whether a Playwright workflow chooses its server lines per trigger: its
 * matrices take the `decide` job's lines, and the 4.x line uploads under its own
 * flags, so a 6.x-only pull request still has the 4.x coverage, carried forward.
 */
export function choosesLines(workflow) {
  return /^\s*falkordb:\s*\$\{\{\s*fromJSON\(needs\.decide\.outputs\.lines\)\s*\}\}\s*(?:#.*)?$/m.test(workflow)
    && LINE4_FLAGS.every((flag) => new RegExp(`^\\s*flags:\\s*['"]?${flag}['"]?\\s*(?:#.*)?$`, 'm').test(workflow));
}

// The branches the gate guards (branch protection requires it there).
const PROTECTED = ['main', 'staging'];

// Recognize coverage from a job's matrix, steps and upload rather than its
// display name, which can use arbitrary GitHub expressions.
function matrixJobs(workflow) {
  const jobs = [];
  let inJobs = false;
  let jobIndent;
  let current;
  for (const line of workflow.split('\n')) {
    if (/^jobs:\s*(?:#.*)?$/.test(line)) { inJobs = true; continue; }
    if (!inJobs || !line.trim() || /^\s*#/.test(line)) continue;
    if (/^\S/.test(line)) break;
    const key = /^( +)(?:"([\w-]+)"|'([\w-]+)'|([\w-]+)):\s*(.*)$/.exec(line);
    if (key && jobIndent === undefined) jobIndent = key[1].length;
    if (key && key[1].length === jobIndent) {
      current = { id: key[2] ?? key[3] ?? key[4], lines: [] };
      jobs.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return jobs.filter((job) => {
    const { lines } = job;
    let strategyIndent;
    let matrixIndent;
    let dimension = false;
    for (const line of lines) {
      const key = /^( +)([\w-]+):/.exec(line);
      if (!key) continue;
      const indent = key[1].length;
      if (strategyIndent !== undefined && indent <= strategyIndent) { strategyIndent = undefined; matrixIndent = undefined; }
      if (matrixIndent !== undefined && indent <= matrixIndent) matrixIndent = undefined;
      if (key[2] === 'strategy') strategyIndent = indent;
      else if (key[2] === 'matrix' && strategyIndent !== undefined) matrixIndent = indent;
      else if (key[2] === 'falkordb' && matrixIndent !== undefined) dimension = true;
    }
    if (!dimension) return false;
    const text = lines.join('\n');
    const smokeStep = /^\s*-\s*name:\s*Run smoke tests against FalkorDB\s*(?:#.*)?$/m.test(text);
    const e2eStep = /^\s*-\s*name:\s*(?:Build the e2e coverage report|Collect docker coverage and exact build artifacts)\s*(?:#.*)?$/m.test(text);
    const codecov = /^\s*(?:-\s*)?uses:\s*['"]?codecov\/codecov-action@/m.test(text);
    const smokeUpload = codecov && /^\s*flags:\s*['"]?smoke['"]?\s*(?:#.*)?$/m.test(text);
    const e2eUpload = codecov && /^\s*flags:\s*['"]?e2e['"]?\s*(?:#.*)?$/m.test(text);
    if (smokeStep !== smokeUpload || e2eStep !== e2eUpload) throw new Error('Unrecognized FalkorDB matrix coverage job');
    job.smoke = smokeStep;
    return smokeStep || e2eStep;
  });
}

/** A GitHub path filter glob as a regular expression over a repository path. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      // `**/` matches any number of directories, `**` anything.
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * The `paths` and `paths-ignore` filters of one event (`push` or
 * `pull_request`) in a workflow file. Reads the block layout these
 * workflows use, not YAML in general.
 */
export function pathFilters(workflow, event) {
  const lines = workflow.split('\n');
  const onAt = lines.findIndex((l) => /^on:\s*$/.test(l));
  if (onAt < 0) return {};
  let eventIndent;
  let list;
  let listIndent;
  const filters = {};
  for (const line of lines.slice(onAt + 1)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (/^\S/.test(line)) break; // the next top-level key
    const indent = line.length - line.trimStart().length;
    const key = /^(\s*)([\w-]+):/.exec(line);
    if (eventIndent === undefined) {
      if (key && key[2] === event) eventIndent = indent;
      continue;
    }
    if (indent <= eventIndent) break; // the next event
    const item = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(#.*)?$/.exec(line);
    if (list && item && indent > listIndent) {
      filters[list].push(item[1]);
    } else if (key) {
      list = key[2] === 'paths' || key[2] === 'paths-ignore' ? key[2] : undefined;
      listIndent = indent;
      if (list) filters[list] = [];
    }
  }
  return filters;
}

// GitHub matches path filters against the first 300 changed files only.
const FILTERED_FILES = 300;

/**
 * Whether the gate can tell from `files` which workflows GitHub runs: past
 * 300 changed files GitHub's choice is its own, and the gate trusts the
 * runs it started.
 */
export function filtersApply(files) {
  return files.length <= FILTERED_FILES;
}

/** Whether a workflow with these filters runs for a change to `files`, as GitHub decides. */
export function runsFor(filters, files) {
  if (filters.paths) {
    const res = filters.paths.map(globToRegExp);
    return files.some((f) => res.some((re) => re.test(f)));
  }
  if (filters['paths-ignore']) {
    const res = filters['paths-ignore'].map(globToRegExp);
    return files.some((f) => !res.some((re) => re.test(f)));
  }
  return true;
}

/**
 * The runs a trigger made: a commit pushed to staging and at the head of a
 * pull request into main has both push and pull_request runs, and the gate
 * of each trigger judges its own; for a pull request, its own runs.
 */
export function runsOf(event, runs, prNumber) {
  return runs.filter((run) => run.event === event
    // A commit at the head of two pull requests has runs for each; GitHub
    // names a run's pull requests (none for one from a fork).
    && (prNumber === undefined || !run.pull_requests?.length || run.pull_requests.some((p) => p.number === prNumber)));
}

/** Each workflow's latest run (a re-run is the run that counts). */
function latestRuns(runs) {
  const latest = new Map();
  for (const run of runs) {
    const seen = latest.get(run.name);
    if (!seen || run.id > seen.id) latest.set(run.name, run);
  }
  return latest;
}

/**
 * The expected workflows still to finish: missing (not started yet), or
 * started and not completed. A run waiting for approval has not run.
 */
export function waitingFor(expected, runs) {
  const latest = latestRuns(runs);
  return expected.filter((name) => {
    const run = latest.get(name);
    return !run || run.status !== 'completed' || run.conclusion === 'action_required';
  });
}

// A pull request moved to another base: by hand, or by GitHub when its base
// branch was merged and deleted.
const MOVES = ['base_ref_changed', 'automatic_base_change_succeeded'];

/**
 * When a pull request last moved to another base, if that was after any
 * expected workflow's latest run was made (its coverage is the old base's).
 */
export function movedSince(timeline, runs, expected) {
  const moves = timeline.filter((e) => MOVES.includes(e.event)).map((e) => e.created_at).sort();
  const movedAt = moves.at(-1);
  if (!movedAt) return undefined;
  const latest = latestRuns(runs);
  return expected.some((name) => latest.get(name) && latest.get(name).created_at < movedAt) ? movedAt : undefined;
}

/** The expected workflows with no run at all for the trigger. */
export function notStarted(expected, runs) {
  const started = new Set(runs.map((run) => run.name));
  return expected.filter((name) => !started.has(name));
}

/**
 * The coverage jobs of the finished workflows that did not produce their
 * coverage, as `Workflow: job`: a job missing from its workflow's latest run,
 * or one whose tests or report step is missing or did not succeed (their
 * coverage is missing or partial, and Codecov would fill the gap with an
 * earlier commit's). `jobs` maps a run's id to its jobs, as GitHub lists them
 * (each job's latest attempt). A failure anywhere else in a workflow (an
 * installer, an APK, a security scan) leaves its coverage complete.
 */
export function unsuccessful(expected, runs, jobs, workflows = COVERAGE_WORKFLOWS) {
  const latest = latestRuns(runs);
  const failed = [];
  for (const name of expected) {
    const run = latest.get(name);
    const ran = (run && jobs.get(run.id)) ?? [];
    for (const [jobName, { steps }] of Object.entries(workflows[name].jobs)) {
      const job = ran.find((j) => j.name === jobName);
      const produced = job && steps.every((step) => job.steps?.some((s) => s.name === step && s.conclusion === 'success'));
      if (!produced) failed.push(`${name}: ${jobName}`);
    }
  }
  return failed;
}

/** The name an upload goes by: the job's upload name, or its flags when it has none. */
function uploadName(upload) {
  return upload.name || upload.flags.join(',');
}

/**
 * The uploads that count: of the commit's own, the latest of each job (a
 * re-run's upload, named after the same job, replaces an earlier attempt's);
 * and the carried-forward ones.
 */
export function currentUploads(uploads) {
  const latest = new Map();
  const carried = [];
  for (const upload of uploads) {
    if (upload.upload_type === 'carriedforward') {
      carried.push(upload);
      continue;
    }
    const job = uploadName(upload);
    const seen = latest.get(job);
    if (!seen || upload.created_at > seen.created_at) latest.set(job, upload);
  }
  return [...latest.values(), ...carried];
}

/** The commit's own current uploads that Codecov could not process. */
export function failedUploads(uploads) {
  return currentUploads(uploads).filter((u) => u.upload_type !== 'carriedforward' && u.state === 'error');
}

/**
 * The flags the expected workflows upload that the commit has no upload of
 * its own for (a carried-forward one is an earlier commit's).
 */
export function missingFlags(expected, uploads, workflows = COVERAGE_WORKFLOWS) {
  const uploaded = new Set(uploads
    .filter((u) => u.upload_type !== 'carriedforward' && u.state !== 'error')
    .flatMap((u) => u.flags));
  return expected.flatMap((name) => workflows[name].flags).filter((flag) => !uploaded.has(flag));
}

/**
 * The uploads the expected workflows' coverage jobs make that the commit has
 * no current upload of its own for. An upload that failed does not fail its
 * job, so one shard's lost upload, its flag still uploaded by the others,
 * shows only here.
 */
export function missingUploads(expected, uploads, workflows = COVERAGE_WORKFLOWS) {
  const uploaded = new Set(currentUploads(uploads)
    .filter((u) => u.upload_type !== 'carriedforward' && u.state !== 'error')
    .map(uploadName));
  return expected
    .flatMap((name) => Object.values(workflows[name].jobs).map((job) => job.upload))
    .filter((name) => !uploaded.has(name));
}

/**
 * Whether Codecov has processed every current upload of the commit (an
 * earlier attempt's upload, stuck part way, does not hold the gate).
 */
export function codecovSettled(uploads) {
  return currentUploads(uploads).every((u) => ['merged', 'complete', 'error'].includes(u.state));
}

/**
 * The flags with no coverage at all for the commit, neither an upload of its
 * own nor one carried forward: their code would be left out of the total.
 */
export function absentFlags(uploads) {
  const present = new Set(currentUploads(uploads).filter((u) => u.state !== 'error').flatMap((u) => u.flags));
  return Object.values(COVERAGE_WORKFLOWS).flatMap((w) => w.flags).filter((flag) => !present.has(flag));
}

/** A coverage status for `pct` against `target`. */
export function verdict(pct, target) {
  const shown = `${(Math.floor(pct * 100) / 100).toFixed(2)}%`;
  return pct >= target
    ? { state: 'success', description: `${shown} (target ${target}%)` }
    : { state: 'failure', description: `${shown}, below the ${target}% target` };
}

/**
 * The head's line numbers a unified diff adds or changes; every line when
 * GitHub gave no diff (too large), since then it cannot say which.
 */
export function changedLines(patch) {
  if (patch === undefined) return 'all';
  const lines = new Set();
  let line = 0;
  for (const text of patch.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
    } else if (text.startsWith('+')) {
      lines.add(line);
      line += 1;
    } else if (!text.startsWith('-') && !text.startsWith('\\')) {
      line += 1;
    }
  }
  return lines;
}

/**
 * Patch totals: of the lines a pull request changes (`changes`, GitHub's
 * changed files with their diffs), those the commit's Codecov report counts
 * (its `line_coverage`: 0 hit, 1 missed, 2 partial).
 */
export function patchTotals(changes, reportFiles) {
  const coverage = new Map(reportFiles.map((f) => [f.name, f.line_coverage]));
  const totals = { hits: 0, misses: 0, partials: 0 };
  for (const change of changes) {
    const lines = coverage.get(change.filename);
    if (change.status === 'removed' || !lines) continue;
    const changed = changedLines(change.patch);
    for (const [line, state] of lines) {
      if (changed !== 'all' && !changed.has(line)) continue;
      if (state === 0) totals.hits += 1;
      else if (state === 1) totals.misses += 1;
      else totals.partials += 1;
    }
  }
  return totals;
}

/** The coverage/patch status from patch totals. */
export function patchVerdict(patch, target) {
  const lines = patch.hits + patch.misses + patch.partials;
  if (lines === 0) return { state: 'success', description: 'No changed lines to cover' };
  return verdict((100 * patch.hits) / lines, target);
}

/** Resolves after `ms` milliseconds. */
function wait(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/**
 * Whether an API error may pass on its own: a server error, rate limiting
 * (a 429, or a 403 that says so, as GitHub's and Codecov's do), or no response.
 */
export function transient(error) {
  if (!error.status || error.status >= 500 || error.status === 429) return true;
  return error.status === 403 && /rate limit/i.test(error.message);
}

// How long a gate may take: its job stops at 30 minutes, which would leave
// its statuses pending; this leaves time to post an error instead.
export const BUDGET_MS = 25 * 60_000;

/**
 * `call`, tried again after a transient error, up to `attempts` times in
 * all, and only while `timeLeft()` has room for another wait.
 */
export async function retry(call, sleep, attempts = 5, timeLeft = () => Infinity) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      if (!transient(error) || attempt >= attempts || timeLeft() < 20_000) throw error;
      console.log(`Retrying after: ${error.message}`);
      await sleep(20_000);
    }
  }
}

/** A JSON API call. The token goes to GitHub's API only, whatever the caller passes. */
async function api(url, { token, method = 'GET', body } = {}) {
  const github = new URL(url).origin === GITHUB;
  const res = await fetch(url, {
    method,
    headers: {
      accept: github ? 'application/vnd.github+json' : 'application/json',
      ...(github && token && { authorization: `Bearer ${token}` }),
      ...(body && { 'content-type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) {
    throw Object.assign(new Error(`${method} ${url}: ${res.status} ${await res.text()}`), { status: res.status });
  }
  return res.json();
}

/**
 * Every result of a Codecov list, following each page's `next` link (which
 * Codecov gives over http) until there is none. `get` fetches one page.
 */
export async function followPages(url, get) {
  const results = [];
  for (let next = url; next;) {
    const page = await get(next);
    results.push(...page.results);
    next = page.next?.replace(/^http:/, 'https:');
  }
  return results;
}

/** Every page of a GitHub list, `pick` taking the items out of each response. GitHub pages by number. */
async function allPages(fetchPage, pick = (page) => page) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const batch = pick(await fetchPage(page));
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

/**
 * Posts statuses to `sha`, retrying GitHub's passing errors, and remembers in
 * `decided` the contexts given a verdict (not pending) that GitHub accepted.
 */
export function statusPoster({ gh, sha, targetUrl, dryRun = false, sleep = wait }) {
  const decided = new Set();
  const post = async (context, { state, description }) => {
    if (dryRun) {
      console.log(`would post ${context}: ${state}, ${description}`);
    } else {
      await retry(() => gh(`statuses/${sha}`, {
        method: 'POST',
        body: { context, state, description, target_url: targetUrl() },
      }), sleep);
    }
    // Only a verdict GitHub accepted: else the failure handler still marks it.
    if (state !== 'pending') decided.add(context);
  };
  return { post, decided };
}

/**
 * After the gate failed: marks `error` on each status this run gave no
 * verdict, rather than leave an earlier run's pending; a verdict it posted
 * stays.
 */
export async function postFailure({ post, decided, contexts, error }) {
  const description = `The coverage gate failed: ${error.message}`.slice(0, 140);
  for (const context of contexts.filter((c) => !decided.has(c))) {
    await post(context, { state: 'error', description }).catch(() => {});
  }
}

async function main() {
  const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, SHA: sha, EVENT: event, BRANCH: branch } = process.env;
  const target = Number(process.env.TARGET ?? 85);
  const gh = (path, options) => api(`${GITHUB}/repos/${repo}/${path}`, { token, ...options });

  // A pull request's gate posts coverage/project and coverage/patch (which
  // branch protection requires); a push's posts its project verdict under a
  // name of its own, so that on a commit both pushed to staging and at the
  // head of a pull request into main it cannot overwrite the pull request's.
  const contexts = event === 'pull_request' ? ['coverage/project', 'coverage/patch'] : ['coverage/project (push)'];
  let pr;
  const { post, decided } = statusPoster({
    gh,
    sha,
    targetUrl: () => `https://app.codecov.io/gh/${repo}/${pr ? `pull/${pr.number}` : `commit/${sha}`}`,
    dryRun: Boolean(process.env.DRY_RUN),
  });

  try {
    // The pull request, for a pull_request run: one whose head is still this
    // commit (else a newer commit's gate decides) and that targets a
    // protected branch. GitHub names it only for one from this repository,
    // so look one from a fork up by its head branch.
    if (event === 'pull_request') {
      const candidates = process.env.PR
        ? [await gh(`pulls/${process.env.PR}`)]
        : await gh(`pulls?state=open&per_page=100&head=${encodeURIComponent(`${process.env.HEAD_OWNER}:${branch}`)}`);
      pr = candidates.find((p) => p.head.sha === sha && PROTECTED.includes(p.base.ref));
      if (!pr) {
        console.log(`No open pull request into ${PROTECTED.join(' or ')} has ${sha} as its head`);
        return;
      }
    } else if (!PROTECTED.includes(branch)) {
      console.log(`${branch} is not a protected branch: no gate`);
      return;
    }
    const done = await gate({ gh, post, contexts, pr, sha, repo, target });
    // The workflow tells Codecov to post its comment once the gate decided.
    if (done && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'decided=true\n');
  } catch (error) {
    await postFailure({ post, decided, contexts, error });
    throw error;
  }
}

/**
 * Decides the gate of `sha` and posts it, or posts it as pending. `gh` and
 * `codecov` fetch from GitHub's and Codecov's APIs, `sleep` waits between
 * polls of Codecov. Resolves to whether coverage/project was decided.
 */
export async function gate({
  gh, codecov = (url) => api(url), sleep = wait, now = Date.now, deadline = now() + BUDGET_MS,
  post, contexts, pr, sha, repo, target,
}) {
  // Every wait below shares one deadline, so the gate decides, or fails and
  // says so, before its job is stopped.
  const timeLeft = () => deadline - now();
  const again = (call) => retry(call, sleep, 5, timeLeft);
  // The workflows this commit triggers, as their path filters decide.
  // The files the trigger changed: a pull request's whole diff, or the pushed
  // commit's own changes (for a merge commit, all that the merge brought).
  const changes = pr
    ? await allPages((page) => gh(`pulls/${pr.number}/files?per_page=100&page=${page}`))
    : await allPages((page) => gh(`commits/${sha}?per_page=100&page=${page}`), (page) => page.files ?? []);
  const files = changes.map((f) => f.filename);

  const trigger = pr ? 'pull_request' : 'push';
  // Only the coverage workflows' runs: the gate runs when one of those
  // starts or ends, never another (CodeQL, say), so another still running
  // must not hold it.
  const runs = runsOf(trigger, await allPages(
    (page) => gh(`actions/runs?head_sha=${sha}&per_page=100&page=${page}`),
    (page) => page.workflow_runs,
  ), pr?.number).filter((run) => run.name in COVERAGE_WORKFLOWS);
  // Expected: every coverage workflow the trigger started, and every one
  // whose path filters take these files. GitHub starts all of a trigger's
  // runs at once, so a push of several commits, whose earlier commits the
  // files above leave out, still has a run of each workflow it triggered;
  // and a workflow its files call for is waited for even before it shows.
  const expected = [...new Set(['Build', ...runs.map((run) => run.name)])];
  const baseTip = async () => {
    const branch = await again(() => gh(`branches/${encodeURIComponent(pr.base.ref)}`));
    if (typeof branch?.commit?.sha !== 'string' || !branch.commit.sha) throw new Error('GitHub returned no base branch commit');
    return branch.commit.sha;
  };
  let baseSha = pr ? await baseTip() : sha;
  const baseDefinitions = new Map();
  let matrix = false;
  let baseMatrixSmoke = false;
  let baseChoosesLines = false;
  let headChoosesLines = false;
  let playwrightChanged = false;
  for (const [name, { file }] of Object.entries(COVERAGE_WORKFLOWS)) {
    const definitions = new Map();
    for (const ref of new Set([baseSha, sha])) {
      let content;
      try {
        content = await gh(`contents/${file}?ref=${ref}`);
      } catch (error) {
        if (error.status === 404 && ref === sha && ref !== baseSha) continue;
        throw error;
      }
      const workflow = Buffer.from(content.content, 'base64').toString('utf8');
      definitions.set(ref, workflow);
      if (ref === baseSha) baseDefinitions.set(file, workflow);
      if (name === 'Playwright Tests') {
        const coverageJobs = matrixJobs(workflow);
        if (coverageJobs.length) matrix = true;
        if (ref === baseSha && coverageJobs.some((job) => job.id === 'smoke-tests' && job.smoke)) baseMatrixSmoke = true;
        if (ref === baseSha && choosesLines(workflow)) baseChoosesLines = true;
        if (ref === sha && choosesLines(workflow)) headChoosesLines = true;
      }
    }
    // A changed workflow cannot exploit the 300-file limit to hide a base
    // requirement. Unchanged workflows retain GitHub's existing behavior.
    // The PR-files API returns at most 3,000 files; beyond that limit a
    // workflow change may be absent from the returned records.
    const listed = changes.some((change) => change.filename === file || change.previous_filename === file);
    const hiddenChange = pr && !listed && changes.length >= 3000 && definitions.get(baseSha) !== definitions.get(sha);
    const changed = pr && (listed || hiddenChange);
    if (name === 'Playwright Tests') playwrightChanged = changed;
    if (hiddenChange && !expected.includes(name)) expected.push(name);
    if (changed && !definitions.has(sha) && !expected.includes(name)) expected.push(name);
    for (const [ref, workflow] of definitions) {
      const filters = pathFilters(workflow, trigger);
      if (!expected.includes(name) && (!filters.paths && !filters['paths-ignore']
        || filtersApply(files) || (changed && ref === baseSha))
        && runsFor(filters, files)) expected.push(name);
    }
  }
  // A pull request's workflows test it merged into its base: a run made
  // before it last moved to another base measured the old one (a re-run
  // too, which keeps its run's base). Only a push or a reopen tests it anew.
  if (pr) {
    const timeline = await allPages((page) => gh(`issues/${pr.number}/timeline?per_page=100&page=${page}`));
    const movedAt = movedSince(timeline, runs, expected);
    if (movedAt) {
      const description = `Moved to ${pr.base.ref}: its coverage was measured against the old base. Push a commit or reopen the pull request`.slice(0, 140);
      console.log(`Moved at ${movedAt}, after the coverage runs`);
      for (const context of contexts) await post(context, { state: 'failure', description });
      return false;
    }
  }

  // GitHub starts all of a trigger's runs at once: once every run there is
  // has finished, an expected workflow with none will not start by itself
  // (a pull request moved to another base starts no workflow at all).
  const never = runs.every((run) => run.status === 'completed') ? notStarted(expected, runs) : [];
  if (never.length) {
    console.log(`Never ran for this commit: ${never.join(', ')}`);
    const description = `${never.join(', ')} never ran for this commit: push a commit or reopen the pull request`.slice(0, 140);
    for (const context of contexts) await post(context, { state: 'failure', description });
    return false;
  }

  const waiting = waitingFor(expected, runs);
  if (waiting.length) {
    console.log(`Waiting for ${waiting.join(', ')}`);
    for (const context of contexts) await post(context, { state: 'pending', description: `Waiting for ${waiting.join(', ')}` });
    return false;
  }

  // Judged by the jobs that make the coverage, not the whole workflow: a
  // failure elsewhere in it does not touch the coverage.
  const latest = latestRuns(runs);
  const jobs = new Map();
  for (const name of expected) {
    const { id } = latest.get(name);
    jobs.set(id, await allPages((page) => gh(`actions/runs/${id}/jobs?per_page=100&page=${page}`), (page) => page.jobs));
  }
  const playwrightRun = latest.get('Playwright Tests');
  matrix ||= Boolean(playwrightRun && jobs.get(playwrightRun.id).some((job) => Object.hasOwn(MATRIX_PLAYWRIGHT, job.name)));
  // Only the trusted base can authorize carrying smoke forward when its
  // path-filtered Playwright workflow did not run. Before that migration,
  // retain the legacy Build smoke requirement even if the head uses a matrix.
  const matrixRequirements = matrix && (expected.includes('Playwright Tests') || baseMatrixSmoke);
  // A pull request may leave the 4.x line out only when the trusted base chooses
  // lines that way, the pull request does not change that workflow, and no 4.x job
  // ran. Its 6.x jobs are still required (a broken build fails them too), and its
  // 4.x coverage must be carried forward, checked once Codecov has the uploads.
  const ran = playwrightRun ? jobs.get(playwrightRun.id) : [];
  const skips4x = Boolean(pr) && matrixRequirements && baseChoosesLines && !playwrightChanged
    && expected.includes('Playwright Tests')
    && !ran.some((job) => Object.hasOwn(MATRIX_PLAYWRIGHT, job.name) && !Object.hasOwn(MATRIX_PLAYWRIGHT_6X, job.name));
  const workflows = matrixRequirements ? {
    ...COVERAGE_WORKFLOWS,
    Build: { ...COVERAGE_WORKFLOWS.Build, flags: ['unit'], jobs: { build: COVERAGE_WORKFLOWS.Build.jobs.build } },
    'Playwright Tests': {
      ...COVERAGE_WORKFLOWS['Playwright Tests'],
      flags: ['e2e', 'smoke', ...(headChoosesLines && !skips4x ? LINE4_FLAGS : [])],
      jobs: skips4x ? MATRIX_PLAYWRIGHT_6X : MATRIX_PLAYWRIGHT,
    },
  } : COVERAGE_WORKFLOWS;
  const failed = unsuccessful(expected, runs, jobs, workflows);
  if (failed.length) {
    console.log(`Did not produce their coverage: ${failed.join(', ')}`);
    const description = `${failed.join(', ')} did not succeed: the coverage is incomplete`.slice(0, 140);
    for (const context of contexts) await post(context, { state: 'failure', description });
    return false;
  }

  // Uploads can appear after their workflow finishes. Wait for every required
  // name and for processing (up to 15 minutes), riding out passing API errors.
  const base = `${CODECOV}/${repo.split('/')[0]}/repos/${repo.split('/')[1]}`;
  let uploads;
  for (let attempt = 0; ; attempt += 1) {
    try {
      uploads = await followPages(`${base}/commits/${sha}/uploads/?page_size=100`, codecov);
      if (uploads.length && codecovSettled(uploads)
        && (!missingUploads(expected, uploads, workflows).length || failedUploads(uploads).length)) break;
    } catch (error) {
      if (!transient(error)) throw error;
      console.log(`Codecov: ${error.message}`);
    }
    if (attempt >= 45 || timeLeft() < 20_000) {
      if (uploads?.length && codecovSettled(uploads)) break;
      throw new Error('Codecov did not process every upload in time');
    }
    await sleep(20_000);
  }

  // One shard's lost upload would leave its flag looking complete.
  const broken = failedUploads(uploads);
  if (broken.length) {
    const names = broken.map((u) => u.name || u.flags.join(',')).join(', ');
    console.log(`Codecov could not process: ${names}`);
    for (const context of contexts) await post(context, { state: 'failure', description: `Codecov could not process ${broken.length} upload(s): ${names}`.slice(0, 140) });
    return false;
  }

  // A workflow the commit did not trigger counts through its flag carried
  // forward from an earlier commit; with none to carry, its code is missing.
  const absent = absentFlags(uploads);
  if (absent.length) {
    console.log(`No coverage at all of ${absent.join(', ')}`);
    for (const context of contexts) await post(context, { state: 'failure', description: `No ${absent.join(', ')} coverage for this commit, uploaded or carried forward` });
    return false;
  }

  if (skips4x) {
    const carried = new Set(currentUploads(uploads)
      .filter((upload) => upload.upload_type === 'carriedforward' && upload.state !== 'error')
      .flatMap((upload) => upload.flags));
    const lacking = LINE4_FLAGS.filter((flag) => !carried.has(flag));
    if (lacking.length) {
      console.log(`The 4.x line was not tested and has no carried-forward ${lacking.join(', ')}`);
      for (const context of contexts) await post(context, { state: 'failure', description: `No carried-forward ${lacking.join(', ')} coverage for the untested 4.x line: update the branch from ${pr.base.ref}`.slice(0, 140) });
      return false;
    }
  }

  if (baseMatrixSmoke && !expected.includes('Playwright Tests')
    && !currentUploads(uploads).some((upload) => upload.upload_type === 'carriedforward'
      && upload.state !== 'error' && upload.flags.includes('smoke'))) {
    for (const context of contexts) await post(context, { state: 'failure', description: 'No carried-forward smoke coverage for the skipped matrix workflow' });
    return false;
  }

  const missing = missingFlags(expected, uploads, workflows);
  if (missing.length) {
    console.log(`No upload of ${missing.join(', ')}`);
    for (const context of contexts) await post(context, { state: 'failure', description: `No ${missing.join(', ')} coverage was uploaded for this commit` });
    return false;
  }

  const lost = missingUploads(expected, uploads, workflows);
  if (lost.length) {
    console.log(`No upload named ${lost.join(', ')}`);
    for (const context of contexts) await post(context, { state: 'failure', description: `No ${lost.join(', ')} upload for this commit: the coverage is incomplete`.slice(0, 140) });
    return false;
  }

  // The commit's report, not its summary (commits/<sha>/): the summary's
  // totals can still be an earlier merge's after every upload is processed.
  const report = await again(() => codecov(`${base}/report/?sha=${sha}`));
  if (typeof report.totals?.coverage !== 'number') throw new Error('Codecov has no coverage total for the commit');
  if (!Array.isArray(report.files)) throw new Error('Codecov has no report of the commit');
  const checkBase = async () => {
    if (!pr) return;
    const currentPr = await again(() => gh(`pulls/${pr.number}`));
    if (currentPr.base?.ref !== pr.base.ref) {
      throw new Error('The base branch changed during coverage evaluation; rerun the gate');
    }
    const current = await baseTip();
    if (current === baseSha) return;
    for (const [file, previous] of baseDefinitions) {
      const content = await gh(`contents/${file}?ref=${current}`);
      if (Buffer.from(content.content, 'base64').toString('utf8') !== previous) {
        throw new Error('The base branch changed during coverage evaluation; rerun the gate');
      }
    }
    baseSha = current;
  };
  await checkBase();
  const project = verdict(report.totals.coverage, target);
  console.log(`${contexts[0]}: ${project.description}`);
  await post(contexts[0], project);
  if (pr) {
    // The pull request's diff is its head's: if it moved on, the diff read
    // above may be the newer head's, whose own gate decides.
    const { head } = await again(() => gh(`pulls/${pr.number}`));
    if (head.sha !== sha) {
      console.log(`The pull request moved on to ${head.sha}: its own gate will post`);
      return true;
    }
    try {
      await checkBase();
    } catch (error) {
      for (const context of [...contexts].reverse()) {
        try {
          await post(context, { state: 'error', description: 'Base requirements could not be rechecked; rerun the gate' });
        } catch (postError) {
          console.error(`Could not invalidate ${context}:`, postError);
        }
      }
      throw error;
    }
    // The lines it changes against what the commit's report says of them.
    // (Codecov's comparison endpoint would do this, but it fails on Codecov's
    // own GitHub rate limit; its report of the commit does not.)
    const patch = patchVerdict(patchTotals(changes, report.files), target);
    console.log(`${contexts[1]}: ${patch.description}`);
    await post(contexts[1], patch);
  }
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
