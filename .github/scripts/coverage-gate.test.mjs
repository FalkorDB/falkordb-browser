import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BUDGET_MS, COVERAGE_WORKFLOWS, MATRIX_PLAYWRIGHT, MATRIX_PLAYWRIGHT_6X, changedLines, choosesLines, codecovSettled, failedUploads,
  followPages, gate, globToRegExp, postFailure, retry, statusPoster,
  transient, missingFlags, missingUploads, absentFlags, movedSince, notStarted, patchTotals, patchVerdict, pathFilters, runsFor, runsOf, unsuccessful,
  verdict, waitingFor,
} from './coverage-gate.mjs';
import { ALL_LINES } from './falkordb-lines.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CURRENT_WORKFLOWS = {
  ...COVERAGE_WORKFLOWS,
  Build: { ...COVERAGE_WORKFLOWS.Build, flags: ['unit'], jobs: { build: COVERAGE_WORKFLOWS.Build.jobs.build } },
  'Playwright Tests': { ...COVERAGE_WORKFLOWS['Playwright Tests'], flags: ['e2e', 'smoke'], jobs: MATRIX_PLAYWRIGHT },
};

const LEGACY_PLAYWRIGHT = `name: Playwright Tests
on:
  push:
    paths-ignore:
      - '**/*.md'
      - 'LICENSE.txt'
      - 'helm/**'
      - '.github/workflows/helm-chart.yml'
      - '.github/dependabot.yml'
  pull_request:
    paths-ignore:
      - '**/*.md'
      - 'LICENSE.txt'
      - 'helm/**'
      - '.github/workflows/helm-chart.yml'
      - '.github/dependabot.yml'
jobs:
  legacy:
    name: Run stateless tests
`;
const legacyWorkflow = (file) => file.endsWith('/playwright.yml')
  ? LEGACY_PLAYWRIGHT : readFileSync(`${ROOT}${file}`, 'utf8');

// A job as GitHub lists it, it and its steps each ending in `conclusion`.
const job = (name, steps, conclusion = 'success') => ({ name, conclusion, run_attempt: 1, steps: steps.map((step) => ({ name: step, conclusion })) });
// A coverage workflow's coverage jobs, as `jobs` names them.
const coverageJobs = (workflow, conclusion = 'success') => Object.entries(COVERAGE_WORKFLOWS[workflow].jobs)
  .map(([name, { steps }]) => job(name, ['Checkout', ...steps], conclusion));

test('matches paths as GitHub path filters do', () => {
  const md = globToRegExp('**/*.md');
  assert.ok(md.test('README.md'));
  assert.ok(md.test('desktop/README.md'));
  assert.ok(!md.test('README.mdx'));
  const helm = globToRegExp('helm/**');
  assert.ok(helm.test('helm/chart/values.yaml'));
  assert.ok(!helm.test('helmet.ts'));
  const exact = globToRegExp('.github/dependabot.yml');
  assert.ok(exact.test('.github/dependabot.yml'));
  assert.ok(!exact.test('.github/dependabotXyml'));
  assert.ok(globToRegExp('lib/*.ts').test('lib/utils.ts'));
  assert.ok(!globToRegExp('lib/*.ts').test('lib/token-storage/index.ts'));
});

const WORKFLOW = `name: Example

# A comment before the triggers.
on:
  push:
    branches: ["main", "staging"]
    paths:
      - "desktop/**"
      # The web app it bundles.
      - "app/**"
# A comment at the margin, between two events.
  pull_request:
    paths-ignore:
      - '**/*.md'
      - 'helm/**'
  workflow_dispatch:

jobs:
  build:
    runs-on: ubuntu-latest
`;

test('reads the path filters of each event', () => {
  assert.deepEqual(pathFilters(WORKFLOW, 'push'), { paths: ['desktop/**', 'app/**'] });
  assert.deepEqual(pathFilters(WORKFLOW, 'pull_request'), { 'paths-ignore': ['**/*.md', 'helm/**'] });
  assert.deepEqual(pathFilters('on:\n  pull_request:\n  push:\n    branches: [main]\n', 'pull_request'), {});
  assert.deepEqual(pathFilters('name: x\n', 'push'), {});
});

test('decides whether a workflow runs as GitHub does', () => {
  assert.ok(runsFor({}, ['README.md']));
  assert.ok(runsFor({ paths: ['desktop/**'] }, ['README.md', 'desktop/main.cjs']));
  assert.ok(!runsFor({ paths: ['desktop/**'] }, ['app/page.tsx']));
  assert.ok(!runsFor({ 'paths-ignore': ['**/*.md'] }, ['README.md', 'docs/x.md']));
  assert.ok(runsFor({ 'paths-ignore': ['**/*.md'] }, ['README.md', 'app/page.tsx']));
});

test('expects the coverage workflows their own path filters run', () => {
  const expected = (event, files) => Object.entries(COVERAGE_WORKFLOWS)
    .filter(([, { file }]) => runsFor(pathFilters(readFileSync(`${ROOT}${file}`, 'utf8'), event), files))
    .map(([name]) => name);
  assert.deepEqual(expected('pull_request', ['README.md']), ['Build', 'Playwright Tests']);
  assert.deepEqual(expected('pull_request', ['app/graph/page.tsx']), ['Build', 'Playwright Tests', 'Desktop app']);
  assert.deepEqual(expected('pull_request', ['mobile/capacitor.config.ts']), ['Build', 'Playwright Tests', 'Mobile app']);
  assert.deepEqual(expected('push', ['helm/values.yaml']), ['Build', 'Playwright Tests']);
});

test('waits for an expected workflow until its latest run has completed', () => {
  const expected = ['Build', 'Playwright Tests'];
  assert.deepEqual(waitingFor(expected, []), expected);
  assert.deepEqual(waitingFor(expected, [
    { id: 1, name: 'Build', status: 'completed', conclusion: 'success' },
    { id: 2, name: 'Playwright Tests', status: 'in_progress', conclusion: null },
  ]), ['Playwright Tests']);
  // Waiting for a maintainer to approve it is not finished.
  assert.deepEqual(waitingFor(['Build'], [{ id: 1, name: 'Build', status: 'completed', conclusion: 'action_required' }]), ['Build']);
  // A re-run is the run that counts.
  assert.deepEqual(waitingFor(['Build'], [
    { id: 1, name: 'Build', status: 'completed', conclusion: 'failure' },
    { id: 2, name: 'Build', status: 'queued', conclusion: null },
  ]), ['Build']);
  // A failed run has finished: its coverage is what there is.
  assert.deepEqual(waitingFor(['Build'], [{ id: 1, name: 'Build', status: 'completed', conclusion: 'failure' }]), []);
  // Other workflows do not count.
  assert.deepEqual(waitingFor(['Build'], [
    { id: 1, name: 'Build', status: 'completed', conclusion: 'success' },
    { id: 2, name: 'CodeQL', status: 'in_progress', conclusion: null },
  ]), []);
});

test("judges a trigger's own runs: a push run does not hide a pull request run", () => {
  // A staging commit at the head of a pull request into main.
  const runs = [
    { id: 1, name: 'Build', event: 'pull_request', status: 'in_progress', conclusion: null },
    { id: 2, name: 'Build', event: 'push', status: 'completed', conclusion: 'success' },
  ];
  assert.deepEqual(waitingFor(['Build'], runsOf('pull_request', runs)), ['Build']);
  assert.deepEqual(waitingFor(['Build'], runsOf('push', runs)), []);
  const jobs = new Map([[1, coverageJobs('Build', 'failure')], [2, coverageJobs('Build')]]);
  assert.deepEqual(unsuccessful(['Build'], runsOf('pull_request', [
    { id: 1, name: 'Build', event: 'pull_request', status: 'completed', conclusion: 'failure' },
    { id: 2, name: 'Build', event: 'push', status: 'completed', conclusion: 'success' },
  ]), jobs), ['Build: build', 'Build: smoke-tests']);
});

test("judges a pull request's own runs: another pull request's on the same commit do not count", () => {
  const own = { id: 1, name: 'Build', event: 'pull_request', status: 'completed', conclusion: 'failure', pull_requests: [{ number: 7 }] };
  const other = { id: 2, name: 'Build', event: 'pull_request', status: 'completed', conclusion: 'success', pull_requests: [{ number: 8 }] };
  // A fork's run names no pull request: it is kept.
  const fork = { id: 3, name: 'Playwright Tests', event: 'pull_request', status: 'completed', conclusion: 'success', pull_requests: [] };
  assert.deepEqual(runsOf('pull_request', [own, other, fork], 7).map((r) => r.id), [1, 3]);
  const jobs = new Map([[1, coverageJobs('Build', 'failure')], [2, coverageJobs('Build')]]);
  assert.deepEqual(unsuccessful(['Build'], runsOf('pull_request', [own, other], 7), jobs), ['Build: build', 'Build: smoke-tests']);
  // A push's gate has no pull request to keep to.
  assert.deepEqual(runsOf('push', [{ ...own, event: 'push' }, { ...other, event: 'push' }]).map((r) => r.id), [1, 2]);
});

test('counts a coverage job that did not produce its coverage as incomplete coverage', () => {
  const runs = [
    { id: 1, name: 'Build', status: 'completed', conclusion: 'failure' },
    { id: 2, name: 'Playwright Tests', status: 'completed', conclusion: 'cancelled' },
    { id: 3, name: 'Mobile app', status: 'completed', conclusion: 'failure' },
    { id: 4, name: 'Mobile app', status: 'completed', conclusion: 'success' },
    { id: 5, name: 'Desktop app', status: 'completed', conclusion: 'failure' },
  ];
  const [shard1, ...shards] = coverageJobs('Playwright Tests');
  const jobs = new Map([
    // Build failed in its security scan, a job that makes no coverage.
    [1, [...coverageJobs('Build'), job('security-scan', ['Run Trivy vulnerability scanner'], 'failure')]],
    // Shard 1 was cancelled before its tests ran.
    [2, [{ ...shard1, conclusion: 'cancelled', steps: shard1.steps.map((s) => ({ ...s, conclusion: 'skipped' })) }, ...shards]],
    // The latest run (a re-run) counts.
    [3, coverageJobs('Mobile app', 'failure')],
    [4, coverageJobs('Mobile app')],
    // Packaging failed on macOS, which makes no coverage.
    [5, [...coverageJobs('Desktop app'), job('build (macos-latest)', ['Run desktop tests', 'Build installers'], 'failure')]],
  ]);
  assert.deepEqual(unsuccessful(['Build', 'Playwright Tests', 'Mobile app', 'Desktop app'], runs, jobs), ['Playwright Tests: Run tests (shard 1/6)']);
});

test('judges a coverage job by the steps that make its coverage', () => {
  const runs = [{ id: 1, name: 'Mobile app', status: 'completed', conclusion: 'failure' }];
  const judge = (steps) => unsuccessful(['Mobile app'], runs, new Map([[1, [{ name: 'android', run_attempt: 1, conclusion: 'failure', steps }]]]));
  const step = (name, conclusion = 'success') => ({ name, conclusion });
  // The APK failed to build (a Gradle download, say): the coverage is complete.
  assert.deepEqual(judge([step('Run tests'), step('Build debug APK', 'failure'), step('Build the mobile coverage report')]), []);
  // The tests failed, or never ran: the coverage may be partial.
  assert.deepEqual(judge([step('Run tests', 'failure'), step('Build the mobile coverage report')]), ['Mobile app: android']);
  assert.deepEqual(judge([step('Run tests', 'skipped'), step('Build the mobile coverage report')]), ['Mobile app: android']);
  // The report failed, or a step is gone (renamed): fail closed.
  assert.deepEqual(judge([step('Run tests'), step('Build the mobile coverage report', 'failure')]), ['Mobile app: android']);
  assert.deepEqual(judge([step('Run tests')]), ['Mobile app: android']);
  // The job itself is missing from the run.
  assert.deepEqual(unsuccessful(['Mobile app'], runs, new Map([[1, []]])), ['Mobile app: android']);
  assert.deepEqual(unsuccessful(['Mobile app'], runs, new Map()), ['Mobile app: android']);
});

test('judges a job a partial re-run carried over by the attempt that ran it', () => {
  const runs = [{ id: 1, name: 'Mobile app', status: 'completed', conclusion: 'success' }];
  const judge = (...jobs) => unsuccessful(['Mobile app'], runs, new Map([[1, jobs]]));
  const android = coverageJobs('Mobile app')[0];
  const ran = { ...android, run_attempt: 1 };
  // GitHub lists a carried-over job without steps, in any order.
  const carried = (attempt, conclusion = 'success') => ({ ...android, run_attempt: attempt, conclusion, steps: [] });
  assert.deepEqual(judge(ran, carried(2)), []);
  assert.deepEqual(judge(carried(3), carried(2), ran), []);
  // The job succeeded, but a coverage step was skipped.
  const skipped = { ...ran, steps: ran.steps.map((s, i) => i === 1 ? { ...s, conclusion: 'skipped' } : s) };
  assert.deepEqual(judge(skipped, carried(2)), ['Mobile app: android']);
  // Nothing shows the steps ran.
  assert.deepEqual(judge(carried(1)), ['Mobile app: android']);
  // A later attempt that did not succeed is not carried over.
  for (const conclusion of ['failure', 'cancelled', 'skipped', null]) {
    assert.deepEqual(judge(ran, carried(2, conclusion)), ['Mobile app: android']);
  }
  // A full re-run that failed before it made the job has other jobs only.
  assert.deepEqual(judge(ran, { ...job('setup', ['Checkout'], 'failure'), run_attempt: 2 }), ['Mobile app: android']);
  // A job that ran again counts by its latest attempt only.
  const failing = { ...coverageJobs('Mobile app', 'failure')[0], run_attempt: 1 };
  assert.deepEqual(judge(failing, { ...ran, run_attempt: 2 }), []);
  assert.deepEqual(judge(ran, { ...failing, run_attempt: 2 }), ['Mobile app: android']);
});

test("finds a coverage job's upload missing though its flag was uploaded", () => {
  const uploads = Object.values(COVERAGE_WORKFLOWS['Playwright Tests'].jobs)
    .filter(({ upload }) => upload !== 'e2e-shard-3')
    .map(({ upload }) => ({ name: upload, flags: ['e2e'], upload_type: 'uploaded', state: 'merged' }));
  assert.deepEqual(missingFlags(['Playwright Tests'], uploads), []);
  assert.deepEqual(missingUploads(['Playwright Tests'], uploads), ['e2e-shard-3']);
  // An upload Codecov could not process is not there either.
  assert.deepEqual(missingUploads(['Playwright Tests'], [...uploads, { name: 'e2e-shard-3', flags: ['e2e'], upload_type: 'uploaded', state: 'error' }]), ['e2e-shard-3']);
  assert.deepEqual(missingUploads(['Playwright Tests'], [...uploads, { name: 'e2e-shard-3', flags: ['e2e'], upload_type: 'uploaded', state: 'merged' }]), []);
  // An upload with no name goes by its flags, as Build's did before naming them.
  assert.deepEqual(missingUploads(['Build'], [{ flags: ['unit'], upload_type: 'uploaded', state: 'merged' }, { flags: ['smoke'], upload_type: 'uploaded', state: 'merged' }]), []);
  // Another commit's upload, carried forward, is not this commit's.
  assert.deepEqual(missingUploads(['Build'], [{ name: 'unit', flags: ['unit'], upload_type: 'carriedforward', state: 'complete' }, { name: 'smoke', flags: ['smoke'], upload_type: 'uploaded', state: 'merged' }]), ['unit']);
});

/** Each `jobs:` entry of a workflow file: its id, its own `name:` if any, and its text. */
function jobBlocks(workflow) {
  const lines = workflow.split('\n');
  const blocks = [];
  let inJobs = false;
  for (const line of lines) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (!inJobs) continue;
    if (/^\S/.test(line)) break;
    const id = /^  ([\w-]+):\s*$/.exec(line);
    if (id) blocks.push({ id: id[1], text: '' });
    else if (blocks.length) blocks.at(-1).text += `${line}\n`;
  }
  return blocks;
}

test('one server matrix result fails for any unsuccessful server-backed job', () => {
  const workflow = readFileSync(`${ROOT}.github/workflows/playwright.yml`, 'utf8');
  const blocks = jobBlocks(workflow);
  const jobs = ['smoke-tests', 'test-shards', 'run-stateless-tests', 'run-tls-tests', 'run-cluster-tests', 'run-smoke-docker-tests'];
  const result = blocks.find((block) => block.id === 'server-matrix-result');
  assert.ok(result);
  assert.match(result.text, /^    name: server-matrix result$/m);
  assert.match(result.text, /^    if: \$\{\{ always\(\) \}\}$/m);
  const needs = /^    needs:\n((?:      - [\w-]+\n)+)/m.exec(result.text)?.[1];
  assert.ok(needs);
  assert.deepEqual([...needs.matchAll(/^      - ([\w-]+)$/gm)].map((match) => match[1]), jobs);
  for (const id of jobs) {
    assert.ok(blocks.some((block) => block.id === id), `missing job ${id}`);
  }
  const script = /^        run: \|\n((?:          .*\n)+)/m.exec(result.text)?.[1];
  assert.ok(script);
  const evaluate = (failedJob, conclusion) => {
    const command = script.replace(/\$\{\{\s*needs\.([\w-]+)\.result\s*\}\}/g,
      (_, id) => id === failedJob ? conclusion : 'success');
    return spawnSync('bash', ['-e', '-c', command], { encoding: 'utf8' }).status;
  };
  assert.equal(evaluate(null, null), 0);
  for (const id of jobs) {
    for (const conclusion of ['failure', 'cancelled', 'skipped']) {
      assert.notEqual(evaluate(id, conclusion), 0, `${id}: ${conclusion}`);
    }
  }
});

/** A `name:` with `${{ ... }}` expressions as a pattern of the names GitHub makes of it. */
const namePattern = (name) => new RegExp(`^${name.trim().replace(/^['"]|['"]$/g, '').split(/\$\{\{[^}]*\}\}/)
  .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`);

/** Whether a job block is the job GitHub names `jobName`: by its `name:`, else by its id (with its matrix values). */
function namesJob({ id, text }, jobName) {
  const own = /^    name: (.+)$/m.exec(text);
  if (own) return namePattern(own[1]).test(jobName);
  return jobName === id || (text.includes('matrix:') && namePattern(id + ' (${{ matrix }})').test(jobName));
}

/** A job block's steps that use the Codecov action. */
const codecovSteps = (block) => block.text.split(/^      - /m).filter((s) => s.includes('codecov/codecov-action'));

/** The Codecov steps that upload coverage (rather than, say, `run_command: send-notifications`). */
const uploadSteps = (block) => codecovSteps(block).filter((s) => {
  const command = /^ {10}run_command: (.+)$/m.exec(s);
  return !command || command[1].trim() === 'upload-coverage';
});

/** The name a Codecov upload step uploads as: its `name:`, else its flags (as the gate's uploadName does). */
const uploadStepName = (step) => (/^ {10}name: (.+)$/m.exec(step) ?? /^ {10}flags: (.+)$/m.exec(step))?.[1] ?? '';

/**
 * The Codecov uploads in a workflow file that the gate does not check: a
 * workflow not in COVERAGE_WORKFLOWS, or a job (or upload) not in its `jobs`.
 */
function uncheckedUploads(file, workflow) {
  const workflowName = /^name: (.+)$/m.exec(workflow)?.[1].trim();
  const configured = Object.values(CURRENT_WORKFLOWS).find((w) => w.file === file);
  const blocks = jobBlocks(workflow);
  const unchecked = [];
  // Every use of the action is in a step of a job the parsing found: fail closed on a layout it does not read.
  const found = blocks.reduce((n, block) => n + codecovSteps(block).length, 0);
  const uses = workflow.match(/^\s*(?:-\s+)?uses:\s*['"]?codecov\/codecov-action\b/gm)?.length ?? 0;
  if (found !== uses) unchecked.push(`${file}: ${uses - found} Codecov step(s) outside the jobs' steps`);
  for (const block of blocks) {
    for (const step of uploadSteps(block)) {
      const upload = uploadStepName(step);
      if (!configured || CURRENT_WORKFLOWS[workflowName] !== configured) {
        unchecked.push(`${file}: ${block.id} uploads ${upload} from workflow ${workflowName}, not in COVERAGE_WORKFLOWS`);
        continue;
      }
      const checked = Object.entries(configured.jobs)
        .some(([jobName, job]) => namesJob(block, jobName) && namePattern(upload).test(job.upload));
      if (!checked) unchecked.push(`${file}: ${block.id} uploads ${upload}, not in COVERAGE_WORKFLOWS['${workflowName}'].jobs`);
    }
  }
  return unchecked;
}

test('names only coverage jobs, steps and uploads the workflow files have', () => {
  for (const [workflowName, { file, flags, jobs }] of Object.entries(CURRENT_WORKFLOWS)) {
    const workflow = readFileSync(`${ROOT}${file}`, 'utf8');
    assert.equal(/^name: (.+)$/m.exec(workflow)[1].trim(), workflowName);
    const blocks = jobBlocks(workflow);
    for (const [jobName, { upload, steps }] of Object.entries(jobs)) {
      const block = blocks.find((b) => namesJob(b, jobName));
      assert.ok(block, `${file} has no job ${jobName}`);
      const stepNames = [...block.text.matchAll(/^      - name: (.+)$/gm)].map((m) => namePattern(m[1]));
      for (const step of steps) assert.ok(stepNames.some((re) => re.test(step)), `${file}: ${jobName} has no step ${step}`);
      // Its upload, named and flagged as the gate expects.
      const uploadStep = uploadSteps(block)[0];
      assert.ok(uploadStep, `${file}: ${jobName} uploads no coverage`);
      assert.ok(namePattern(/^ {10}name: (.+)$/m.exec(uploadStep)[1]).test(upload), `${file}: ${jobName} does not upload ${upload}`);
      for (const step of uploadSteps(block)) {
        assert.ok(flags.includes(/^ {10}flags: (.+)$/m.exec(step)[1].trim()), `${file}: ${jobName} uploads another flag`);
      }
    }
  }
  // The matrices the job names count on.
  assertMatrixDimensions(readFileSync(`${ROOT}.github/workflows/playwright.yml`, 'utf8'));
  // Both of the desktop matrices (a pull request's and every other event's), in full: each must hold build (ubuntu-latest).
  const desktopOs = /^ +os: (.+)$/m.exec(readFileSync(`${ROOT}.github/workflows/desktop.yml`, 'utf8'))[1];
  const matrices = /^\$\{\{ fromJSON\(github\.event_name == 'pull_request' && '(.+?)' \|\| '(.+?)'\) \}\}$/.exec(desktopOs);
  assert.ok(matrices, `unrecognized desktop matrix: ${desktopOs}`);
  assert.deepEqual(JSON.parse(matrices[1]), ['ubuntu-latest']);
  assert.deepEqual(JSON.parse(matrices[2]), ['ubuntu-latest', 'macos-latest', 'macos-15-intel', 'windows-latest']);
});

test('checks every coverage upload the workflow files make', () => {
  const dir = `${ROOT}.github/workflows/`;
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(files.length > 0);
  for (const f of files) assert.deepEqual(uncheckedUploads(`.github/workflows/${f}`, readFileSync(`${dir}${f}`, 'utf8')), []);
  // An upload the gate does not know of is caught: a new job, a renamed upload, a new workflow.
  const file = COVERAGE_WORKFLOWS.Build.file;
  const build = readFileSync(`${ROOT}${file}`, 'utf8');
  const upload = (name) => `    steps:\n      - name: Upload\n        uses: codecov/codecov-action@v7\n        with:\n          flags: unit\n          name: ${name}\n`;
  const withJob = (text, job) => text.replace(/^jobs:\n/m, `jobs:\n  ${job}:\n    runs-on: ubuntu-latest\n${upload('lint')}`);
  assert.deepEqual(uncheckedUploads(file, withJob(build, 'lint')), [`${file}: lint uploads lint, not in COVERAGE_WORKFLOWS['Build'].jobs`]);
  assert.deepEqual(uncheckedUploads(file, build.replace(/^ {10}name: unit$/m, '          name: unit-renamed')),
    [`${file}: build uploads unit-renamed, not in COVERAGE_WORKFLOWS['Build'].jobs`]);
  assert.deepEqual(uncheckedUploads('.github/workflows/other.yml', withJob('name: Other\non: push\njobs:\n', 'lint')),
    ['.github/workflows/other.yml: lint uploads lint from workflow Other, not in COVERAGE_WORKFLOWS']);
  // A step the parsing cannot place is not let through.
  assert.equal(uncheckedUploads(file, `${build}\n# moved\n      - uses: codecov/codecov-action@v7\n`).length, 1);
});

test("finds the flags a commit's workflows uploaded no coverage of", () => {
  const uploads = [
    { flags: ['unit'], upload_type: 'uploaded', state: 'merged' },
    { flags: ['smoke'], upload_type: 'uploaded', state: 'merged' },
    // An earlier commit's e2e, carried forward: not this commit's.
    { flags: ['e2e'], upload_type: 'carriedforward', state: 'complete' },
    { flags: ['mobile'], upload_type: 'uploaded', state: 'error' },
  ];
  assert.deepEqual(missingFlags(['Build'], uploads), []);
  assert.deepEqual(missingFlags(['Build', 'Playwright Tests', 'Mobile app'], uploads), ['e2e', 'mobile']);
});

test("finds the commit's uploads Codecov could not process", () => {
  const uploads = [
    { name: 'e2e-shard-1', flags: ['e2e'], upload_type: 'uploaded', state: 'merged' },
    { name: 'e2e-shard-2', flags: ['e2e'], upload_type: 'uploaded', state: 'error' },
    { name: 'CF[1]', flags: ['mobile'], upload_type: 'carriedforward', state: 'error' },
  ];
  assert.deepEqual(failedUploads(uploads).map((u) => u.name), ['e2e-shard-2']);
  // A re-run of that shard uploaded it again: the later upload counts.
  assert.deepEqual(failedUploads([
    { name: 'e2e-shard-2', flags: ['e2e'], upload_type: 'uploaded', state: 'error', created_at: '2026-11-05T12:00:00Z' },
    { name: 'e2e-shard-2', flags: ['e2e'], upload_type: 'uploaded', state: 'merged', created_at: '2026-11-05T12:30:00Z' },
  ]), []);
  // The flag still has another shard's upload: only failedUploads catches it.
  assert.deepEqual(missingFlags(['Playwright Tests'], uploads), []);
});

test('waits until Codecov has processed every upload', () => {
  const upload = (name, state) => ({ name, flags: ['unit'], upload_type: 'uploaded', state });
  assert.ok(codecovSettled([upload('unit', 'merged'), { name: 'CF[1]', flags: ['e2e'], upload_type: 'carriedforward', state: 'complete' }]));
  assert.ok(!codecovSettled([upload('unit', 'merged'), upload('smoke', 'uploaded')]));
  assert.ok(!codecovSettled([upload('unit', 'started')]));
  assert.ok(!codecovSettled([upload('unit', 'processed')]));
  // An earlier attempt's upload, stuck part way, gave way to a re-run's.
  assert.ok(codecovSettled([
    { name: 'e2e-shard-2', flags: ['e2e'], upload_type: 'uploaded', state: 'started', created_at: '2026-11-05T12:00:00Z' },
    { name: 'e2e-shard-2', flags: ['e2e'], upload_type: 'uploaded', state: 'merged', created_at: '2026-11-05T12:30:00Z' },
  ]));
});

test('passes coverage at the target or above, rounding down', () => {
  assert.deepEqual(verdict(95, 95), { state: 'success', description: '95.00% (target 95%)' });
  assert.deepEqual(verdict(94.999, 95), { state: 'failure', description: '94.99%, below the 95% target' });
  assert.deepEqual(verdict(36.67, 95), { state: 'failure', description: '36.67%, below the 95% target' });
});

test('passes a pull request that changes no measured line', () => {
  assert.deepEqual(patchVerdict({ hits: 0, misses: 0, partials: 0 }, 95), { state: 'success', description: 'No changed lines to cover' });
  assert.equal(patchVerdict({ hits: 19, misses: 1, partials: 0 }, 95).state, 'success');
  // A partially covered line is not covered.
  assert.equal(patchVerdict({ hits: 19, misses: 0, partials: 2 }, 95).state, 'failure');
});

test("follows Codecov's next links, over https, to the last page", async () => {
  const pages = {
    'https://codecov.test/uploads/?page_size=2': { results: [1, 2], next: 'http://codecov.test/uploads/?page=2&page_size=2' },
    'https://codecov.test/uploads/?page=2&page_size=2': { results: [3, 4], next: 'http://codecov.test/uploads/?page=3&page_size=2' },
    'https://codecov.test/uploads/?page=3&page_size=2': { results: [5], next: null },
  };
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    if (!pages[url]) throw new Error(`unexpected ${url}`);
    return pages[url];
  };
  assert.deepEqual(await followPages('https://codecov.test/uploads/?page_size=2', get), [1, 2, 3, 4, 5]);
  assert.deepEqual(asked, Object.keys(pages));
  assert.deepEqual(await followPages('https://codecov.test/one', async () => ({ results: [], next: null })), []);
});

// gate() end to end, against fake GitHub and Codecov APIs that serve this
// repository's own workflow files.
const SHA = 'c0ffee';
const run = (name, conclusion = 'success', status = 'completed', event = 'pull_request', created_at = '2026-11-05T10:00:00Z') => ({
  id: Math.random(), name, event, status, conclusion, created_at,
});
const fresh = (name, flags) => ({ name, flags, upload_type: 'uploaded', state: 'merged', created_at: '2026-11-05T12:00:00Z' });
// Mobile is not triggered by these changes: its coverage is carried forward.
const carried = (flag) => ({ name: `CF[${flag}]`, flags: [flag], upload_type: 'carriedforward', state: 'complete' });
const MOBILE = carried('mobile');
const E2E = Object.values(COVERAGE_WORKFLOWS['Playwright Tests'].jobs).map(({ upload }) => fresh(upload, ['e2e']));
const FRESH = [fresh('unit', ['unit']), fresh('smoke', ['smoke']), ...E2E, fresh('desktop', ['desktop']), MOBILE];

function world({
  pr = { number: 7 }, files = ['app/graph/page.tsx'], runs, uploads = [FRESH], coverage = 96,
  patch = { hits: 19, misses: 1, partials: 0 }, reportErrors = [], githubHead = SHA, timeline = [], baseTip = 'base-sha',
  renamedFrom = {}, branchResponse, prBase = 'staging',
  // A run's jobs: by default its coverage jobs, each ending as the run did.
  jobsOf = (r) => coverageJobs(r.name, r.conclusion),
  workflowOf = (file) => legacyWorkflow(file),
} = {}) {
  const posted = [];
  const sleeps = [];
  let clock = 0;
  const pages = [...uploads];
  const baseTips = Array.isArray(baseTip) ? [...baseTip] : [baseTip];
  const prBases = Array.isArray(prBase) ? [...prBase] : [prBase];
  // The pull request changes lines 1..n of app/graph/page.tsx, which the
  // report covers as `patch` says; line 100, covered too, is not changed.
  const n = patch ? patch.hits + patch.misses + patch.partials : 0;
  const states = patch ? [...Array(patch.hits).fill(0), ...Array(patch.misses).fill(1), ...Array(patch.partials).fill(2)] : [];
  const diff = `@@ -1,0 +1,${n} @@\n${states.map((_, i) => `+line ${i + 1}`).join('\n')}`;
  const changes = files.map((filename) => ({
    filename, status: renamedFrom[filename] ? 'renamed' : 'modified',
    ...(renamedFrom[filename] ? { previous_filename: renamedFrom[filename] } : {}),
    patch: filename === 'app/graph/page.tsx' ? diff : '',
  }));
  const reportFiles = [{ name: 'app/graph/page.tsx', line_coverage: [...states.map((state, i) => [i + 1, state]), [100, 0]] }];
  const gh = async (path) => {
    if (path === `pulls/${pr?.number}`) return {
      head: { sha: githubHead },
      base: { ref: prBases.length > 1 ? prBases.shift() : prBases[0] },
    };
    if (path === 'branches/staging') {
      if (branchResponse !== undefined) return branchResponse;
      const tip = baseTips.length > 1 ? baseTips.shift() : baseTips[0];
      if (tip instanceof Error) throw tip;
      return { commit: { sha: tip } };
    }
    if (path.startsWith(`issues/${pr?.number}/timeline`)) return /[?&]page=1(&|$)/.test(path) ? timeline : [];
    if (path.startsWith(`pulls/${pr?.number}/files`)) return /[?&]page=1(&|$)/.test(path) ? changes : [];
    if (path.startsWith(`commits/${SHA}`)) return { files: /[?&]page=1(&|$)/.test(path) ? files.map((filename) => ({ filename })) : [] };
    const jobsPath = /^actions\/runs\/([^/?]+)\/jobs\?/.exec(path);
    if (jobsPath) return { jobs: /[?&]page=1(&|$)/.test(path) ? jobsOf(runs.find((r) => String(r.id) === jobsPath[1])) : [] };
    if (path.startsWith('actions/runs?')) return { workflow_runs: /[?&]page=1(&|$)/.test(path) ? runs : [] };
    if (path.startsWith('contents/')) {
      const file = path.slice('contents/'.length).split('?')[0];
      return { content: Buffer.from(workflowOf(file, path.split('?ref=')[1])).toString('base64') };
    }
    throw new Error(`unexpected GitHub call ${path}`);
  };
  const codecov = async (url) => {
    if (url.includes('/uploads/')) {
      const next = pages.length > 1 ? pages.shift() : pages[0];
      if (next instanceof Error) throw next;
      return { results: next, next: null };
    }
    if (url.includes('/report/')) {
      if (reportErrors.length) throw reportErrors.shift();
      return {
        totals: coverage === null ? null : { coverage },
        ...(patch === null ? {} : { files: reportFiles }),
      };
    }
    throw new Error(`unexpected Codecov call ${url}`);
  };
  const args = {
    gh,
    codecov,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    now: () => clock,
    post: async (context, { state, description }) => { posted.push(`${context} ${state}: ${description}`); },
    contexts: pr ? ['coverage/project', 'coverage/patch'] : ['coverage/project (push)'],
    pr: pr ? { base: { ref: 'staging', sha: 'base-sha' }, ...pr } : undefined,
    sha: SHA,
    repo: 'FalkorDB/falkordb-browser',
    target: 95,
  };
  return { args, posted, sleeps };
}
const ALL_DONE = [run('Build'), run('Playwright Tests'), run('Desktop app')];

const SMOKE_STEPS = ['Run smoke tests against FalkorDB', 'Verify expansion against disposable FalkorDB', 'Build the smoke coverage report'];
const MATRIX_JOBS = [
  ...[4, 6].map((line) => job(`Smoke tests (FalkorDB ${line}.x)`, SMOKE_STEPS)),
  ...[4, 6].flatMap((line) => [
    ...[1, 2, 3, 4, 5, 6].map((n) => job(`Run tests (FalkorDB ${line}.x, shard ${n}/6)`, [`Run Playwright tests (shard ${n} of 6)`, 'Stop the server', 'Build the e2e coverage report'])),
    ...['stateless', 'TLS', 'cluster'].map((type) => job(`Run ${type} tests (FalkorDB ${line}.x)`, [`Run ${type} tests`, 'Stop the server', 'Build the e2e coverage report'])),
    job(`Run smoke tests against local docker build (FalkorDB ${line}.x)`, ['Record existing docker smoke tests', 'Collect docker coverage and exact build artifacts']),
  ]),
];
const MATRIX_UPLOADS = [
  fresh('unit', ['unit']),
  ...[4, 6].flatMap((line) => [
    fresh(`smoke-${line}x`, ['smoke']),
    ...[1, 2, 3, 4, 5, 6].map((n) => fresh(`e2e-${line}x-shard-${n}`, ['e2e'])),
    ...['stateless', 'tls', 'cluster', 'docker'].map((kind) => fresh(`e2e-${line}x-${kind}`, ['e2e'])),
  ]),
  fresh('desktop', ['desktop']), MOBILE,
];
const MATRIX_WORKFLOW = `name: Playwright Tests
on:
  pull_request:
jobs:
  smoke-tests:
    name: Smoke tests (FalkorDB \${{ matrix.falkordb }}.x)
    strategy:
      matrix:
        falkordb: [4, 6]
    steps:
      - name: Run smoke tests against FalkorDB
      - name: Verify expansion against disposable FalkorDB
      - name: Build the smoke coverage report
      - uses: codecov/codecov-action@v7
        with:
          flags: smoke
          name: smoke-\${{ matrix.falkordb }}x
  test-shards:
    name: Run tests (FalkorDB \${{ matrix.falkordb }}.x, shard \${{ matrix.shard }}/6)
    strategy:
      matrix:
        falkordb: [4, 6]
        shard: [1, 2, 3, 4, 5, 6]
    steps:
      - name: Run Playwright tests (shard \${{ matrix.shard }} of 6)
      - name: Stop the server
      - name: Build the e2e coverage report
      - uses: codecov/codecov-action@v7
        with:
          flags: e2e
          name: e2e-\${{ matrix.falkordb }}x-shard-\${{ matrix.shard }}
  run-stateless-tests:
    name: Run stateless tests (FalkorDB \${{ matrix.falkordb }}.x)
    strategy:
      matrix:
        falkordb: [4, 6]
    steps:
      - name: Run stateless tests
      - name: Stop the server
      - name: Build the e2e coverage report
      - uses: codecov/codecov-action@v7
        with:
          flags: e2e
          name: e2e-\${{ matrix.falkordb }}x-stateless
  run-tls-tests:
    name: Run TLS tests (FalkorDB \${{ matrix.falkordb }}.x)
    strategy:
      matrix:
        falkordb: [4, 6]
    steps:
      - name: Run TLS tests
      - name: Stop the server
      - name: Build the e2e coverage report
      - uses: codecov/codecov-action@v7
        with:
          flags: e2e
          name: e2e-\${{ matrix.falkordb }}x-tls
  run-cluster-tests:
    name: Run cluster tests (FalkorDB \${{ matrix.falkordb }}.x)
    strategy:
      matrix:
        falkordb: [4, 6]
    steps:
      - name: Run cluster tests
      - name: Stop the server
      - name: Build the e2e coverage report
      - uses: codecov/codecov-action@v7
        with:
          flags: e2e
          name: e2e-\${{ matrix.falkordb }}x-cluster
  run-smoke-docker-tests:
    name: Run smoke tests against local docker build (FalkorDB \${{ matrix.falkordb }}.x)
    strategy:
      matrix:
        falkordb: [4, 6]
    steps:
      - name: Record existing docker smoke tests
      - name: Collect docker coverage and exact build artifacts
      - uses: codecov/codecov-action@v7
        with:
          flags: e2e
          name: e2e-\${{ matrix.falkordb }}x-docker
`;
function assertMatrixDimensions(workflow) {
  const blocks = jobBlocks(workflow);
  for (const id of ['smoke-tests', 'test-shards', 'run-stateless-tests', 'run-tls-tests', 'run-cluster-tests', 'run-smoke-docker-tests']) {
    const block = blocks.find((b) => b.id === id);
    assert.ok(block, id);
    // Both lines, as a list or as the `decide` job's lines (both, on every
    // trigger but a pull request that leaves 4.x out: see falkordb-lines.mjs).
    assert.match(block.text, /^    strategy:\n(?:^      .*\n)*^      matrix:\n(?:^        .*\n)*^        falkordb: (?:\[4, 6\]|\$\{\{ fromJSON\(needs\.decide\.outputs\.lines\) \}\})$/m, id);
    if (block.text.includes('fromJSON(needs.decide.outputs.lines)')) assert.deepEqual(ALL_LINES, [4, 6]);
  }
  assert.match(blocks.find((b) => b.id === 'test-shards').text, /^        shard: \[1, 2, 3, 4, 5, 6\]$/m);
}

test('matrix fixture names every expected job, coverage step and upload', () => {
  assertMatrixDimensions(MATRIX_WORKFLOW);
  const blocks = jobBlocks(MATRIX_WORKFLOW);
  for (const expected of MATRIX_JOBS) {
    const block = blocks.find((b) => namesJob(b, expected.name));
    assert.ok(block, expected.name);
    for (const step of expected.steps) {
      assert.ok([...block.text.matchAll(/^      - name: (.+)$/gm)].some((m) => namePattern(m[1]).test(step.name)), step.name);
    }
  }
  for (const upload of MATRIX_UPLOADS.filter((u) => /^(smoke|e2e)-[46]x/.test(u.name))) {
    assert.ok(blocks.some((block) => uploadSteps(block).some((step) => namePattern(uploadStepName(step)).test(upload.name))), upload.name);
  }
});
const matrixWorld = (options = {}) => world({
  runs: ALL_DONE,
  uploads: [MATRIX_UPLOADS],
  workflowOf: (file, ref) => ref === SHA && file.endsWith('/playwright.yml')
    ? MATRIX_WORKFLOW
    : legacyWorkflow(file),
  jobsOf: (r) => r.name === 'Build' ? coverageJobs('Build').filter((j) => j.name === 'build')
    : r.name === 'Playwright Tests' ? MATRIX_JOBS : coverageJobs(r.name),
  ...options,
});

test('gate: passes after a partial re-run, reading the steps from the earlier attempt', async () => {
  const jobsOf = (r) => coverageJobs(r.name).flatMap((j) => [{ ...j, run_attempt: 2, steps: [] }, { ...j, run_attempt: 1 }]);
  const { args, posted } = world({ runs: ALL_DONE, jobsOf });
  const paths = [];
  assert.equal(await gate({ ...args, gh: (path) => { paths.push(path); return args.gh(path); } }), true, posted.join());
  const jobCalls = paths.filter((path) => path.includes('/jobs?'));
  assert.ok(jobCalls.length > 0);
  // GitHub returns only the latest attempt unless asked for all.
  assert.ok(jobCalls.every((path) => path.includes('filter=all')));
});

test('matrix fixture check rejects missing matrix dimensions', () => {
  for (const id of ['smoke-tests', 'test-shards', 'run-stateless-tests', 'run-tls-tests', 'run-cluster-tests', 'run-smoke-docker-tests']) {
    const start = MATRIX_WORKFLOW.indexOf(`  ${id}:\n`);
    const dimension = MATRIX_WORKFLOW.indexOf('        falkordb: [4, 6]\n', start);
    const mutated = MATRIX_WORKFLOW.slice(0, dimension) + MATRIX_WORKFLOW.slice(dimension + '        falkordb: [4, 6]\n'.length);
    assert.throws(() => assertMatrixDimensions(mutated), undefined, id);
  }
  assert.throws(() => assertMatrixDimensions(MATRIX_WORKFLOW.replace('        shard: [1, 2, 3, 4, 5, 6]\n', '')));
});

// The matrix with the server lines chosen per trigger (falkordb-lines.mjs).
const LINES_WORKFLOW = MATRIX_WORKFLOW
  .replaceAll('        falkordb: [4, 6]\n', '        falkordb: ${{ fromJSON(needs.decide.outputs.lines) }}\n');
const JOBS_6X = MATRIX_JOBS.filter((j) => !j.name.includes('(FalkorDB 4.x'));
// A 6.x-only commit's uploads: nothing of the 4.x line, uploaded or carried.
const SIX_ONLY_UPLOADS = MATRIX_UPLOADS.filter((u) => !/^(smoke|e2e)-4x/.test(u.name));
const playwrightOnly = (playwrightJobs) => (r) => r.name === 'Build' ? coverageJobs('Build').filter((j) => j.name === 'build')
  : r.name === 'Playwright Tests' ? playwrightJobs : coverageJobs(r.name);
// A pull request into a base whose workflow chooses lines, that tests 6.x only.
const linesWorld = (options = {}) => matrixWorld({
  workflowOf: (file) => file.endsWith('/playwright.yml') ? LINES_WORKFLOW : legacyWorkflow(file),
  jobsOf: playwrightOnly(JOBS_6X),
  uploads: [SIX_ONLY_UPLOADS],
  ...options,
});

test('choosesLines recognizes matrices that take the decide job\'s lines', () => {
  assert.equal(choosesLines(LINES_WORKFLOW), true);
  assert.equal(choosesLines(readFileSync(`${ROOT}.github/workflows/playwright.yml`, 'utf8')), true);
  assert.equal(choosesLines(MATRIX_WORKFLOW), false);
  assert.deepEqual(Object.keys(MATRIX_PLAYWRIGHT_6X), Object.keys(MATRIX_PLAYWRIGHT).filter((n) => n.includes('(FalkorDB 6.x')));
});

test('gate: a full re-run that tests 6.x only does not need the 4.x jobs of an earlier attempt', async () => {
  const failed4x = MATRIX_JOBS.filter((j) => j.name.includes('(FalkorDB 4.x')).map((j) => ({ ...j, conclusion: 'failure', steps: [] }));
  const again = JOBS_6X.map((j) => ({ ...j, run_attempt: 2 }));
  const rerun = linesWorld({ jobsOf: playwrightOnly([...failed4x, ...JOBS_6X, ...again]) });
  assert.equal(await gate(rerun.args), true, rerun.posted.join());
  // A partial re-run lists the 4.x jobs again, so they still count.
  const carried4x = failed4x.map((j) => ({ ...j, run_attempt: 2 }));
  const partial = linesWorld({ jobsOf: playwrightOnly([...failed4x, ...JOBS_6X, ...again, ...carried4x]) });
  assert.equal(await gate(partial.args), false);
  assert.match(partial.posted[0], /failure:.*FalkorDB 4\.x/);
});

test('gate: a pull request the line policy allows to test 6.x only passes on its own uploads', async () => {
  const { args, posted } = linesWorld();
  assert.equal(await gate(args), true);
  assert.match(posted[0], /^coverage\/project success/);
});

test('gate: the trusted line policy, not the pull request, decides whether 4.x may be left out', async () => {
  // Files that need both lines, including the selector, the gate and the workflow
  // themselves: a pull request that edits them cannot excuse its own 4.x run.
  for (const file of ['lib/cypherErrors.ts', 'lib/aclGetUser.ts', '.github/scripts/falkordb-lines.mjs',
    '.github/scripts/coverage-gate.mjs', '.github/scripts/glob.mjs', '.github/workflows/playwright.yml']) {
    const { args, posted } = linesWorld({ files: ['app/graph/page.tsx', file] });
    assert.equal(await gate(args), false, file);
    assert.match(posted[0], /failure: Playwright Tests: .*FalkorDB 4\.x/, file);
  }
  // A rename away from a sensitive path counts too.
  const renamed = linesWorld({ files: ['app/graph/page.tsx', 'lib/renamed.ts'], renamedFrom: { 'lib/renamed.ts': 'lib/cypherOld.ts' } });
  assert.equal(await gate(renamed.args), false);
  // So does a pull request too large for GitHub to list in full.
  const large = linesWorld({ files: ['app/graph/page.tsx', ...Array.from({ length: 2999 }, (_, i) => `docs/${i}.md`)] });
  assert.equal(await gate(large.args), false);
});

test('gate: only a trusted base that chooses lines lets a pull request leave 4.x out', async () => {
  // The head alone choosing lines (its base still tests both) does not.
  const headOnly = linesWorld({
    workflowOf: (file, ref) => file.endsWith('/playwright.yml') ? (ref === SHA ? LINES_WORKFLOW : MATRIX_WORKFLOW) : legacyWorkflow(file),
  });
  assert.equal(await gate(headOnly.args), false);
  assert.match(headOnly.posted[0], /failure: Playwright Tests: Smoke tests \(FalkorDB 4\.x\)/);
  // Nor a push: every push tests both lines.
  const push = linesWorld({ pr: null, runs: ['Build', 'Playwright Tests', 'Desktop app'].map((name) => run(name, 'success', 'completed', 'push')) });
  assert.equal(await gate(push.args), false);
  assert.match(push.posted[0], /^coverage\/project \(push\) failure: .*FalkorDB 4\.x/);
});

test('gate: leaving 4.x out still requires every 6.x coverage job and upload', async () => {
  for (const omitted of JOBS_6X) {
    const missing = linesWorld({ jobsOf: playwrightOnly(JOBS_6X.filter((j) => j !== omitted)) });
    assert.equal(await gate(missing.args), false, omitted.name);
    assert.match(missing.posted[0], /failure:/, omitted.name);
  }
  // A broken build fails the 6.x jobs too, so it never reads as a left-out line.
  const broken = linesWorld({ jobsOf: playwrightOnly([]) });
  assert.equal(await gate(broken.args), false);
  for (const omitted of SIX_ONLY_UPLOADS.filter((u) => /^(smoke|e2e)-6x/.test(u.name))) {
    const missing = linesWorld({ uploads: [SIX_ONLY_UPLOADS.filter((u) => u !== omitted)] });
    assert.equal(await gate({ ...missing.args, deadline: 0 }), false, omitted.name);
  }
});

test('gate: a run with any 4.x job requires every 4.x job', async () => {
  const partial = linesWorld({ jobsOf: playwrightOnly([...JOBS_6X, MATRIX_JOBS[0]]) });
  assert.equal(await gate(partial.args), false);
  assert.match(partial.posted[0], /failure: Playwright Tests: .*FalkorDB 4\.x/);
  const both = linesWorld({ jobsOf: playwrightOnly(MATRIX_JOBS), uploads: [MATRIX_UPLOADS] });
  assert.equal(await gate(both.args), true);
});

test('gate: the actual matrix workflow selects all versioned coverage requirements', async () => {
  const workflowOf = (file, ref) => ref === SHA && file.endsWith('/playwright.yml')
    ? readFileSync(`${ROOT}${file}`, 'utf8') : legacyWorkflow(file);
  assert.equal(await gate(matrixWorld({ workflowOf }).args), true);
  const missing = matrixWorld({
    workflowOf,
    jobsOf: (r) => r.name === 'Build' ? coverageJobs('Build').filter((j) => j.name === 'build')
      : r.name === 'Playwright Tests' ? MATRIX_JOBS.filter((j) => j.name !== 'Smoke tests (FalkorDB 6.x)') : coverageJobs(r.name),
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Smoke tests \(FalkorDB 6\.x\)/);
});

test('gate: matrix requires every 4.x and 6.x coverage job and upload', async () => {
  assert.equal(await gate(matrixWorld().args), true);
  for (const omitted of MATRIX_JOBS) {
    const missing = matrixWorld({ jobsOf: (r) => r.name === 'Build' ? coverageJobs('Build').filter((j) => j.name === 'build')
      : r.name === 'Playwright Tests' ? MATRIX_JOBS.filter((j) => j !== omitted) : coverageJobs(r.name) });
    assert.equal(await gate(missing.args), false, omitted.name);
    assert.match(missing.posted[0], /failure:/);
  }
  for (const omitted of MATRIX_UPLOADS.filter((u) => /^(smoke|e2e)-[46]x/.test(u.name))) {
    const missing = matrixWorld({ uploads: [MATRIX_UPLOADS.filter((u) => u !== omitted)] });
    assert.equal(await gate({ ...missing.args, deadline: 0 }), false, omitted.name);
    assert.match(missing.posted[0], /failure:/);
  }
});

test('gate: PR workflow filters cannot suppress base-required coverage', async () => {
  const missing = world({
    runs: [run('Build'), run('Desktop app')],
    workflowOf: (file, ref) => ref === SHA && file.endsWith('/playwright.yml')
      ? 'name: Playwright Tests\non:\n  pull_request:\n    paths-ignore:\n      - "**"\njobs:\n'
      : legacyWorkflow(file),
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Playwright Tests never ran/);
  const big = world({
    files: [...Array.from({ length: 299 }, (_, i) => `docs/${i}.md`), 'app/graph/page.tsx', '.github/workflows/playwright.yml'],
    runs: [run('Build')],
    workflowOf: (file, ref) => ref === SHA && file.endsWith('/playwright.yml')
      ? 'name: Playwright Tests\non:\n  pull_request:\n    paths-ignore:\n      - "**"\njobs:\n'
      : legacyWorkflow(file),
  });
  assert.equal(await gate(big.args), false);
  assert.match(big.posted[0], /Playwright Tests never ran/);
});

test('gate: matrix jobs cannot be downgraded by editing the PR workflow', async () => {
  const missing = matrixWorld({
    workflowOf: (file, ref) => ref === 'base-sha' && file.endsWith('/playwright.yml')
      ? MATRIX_WORKFLOW : legacyWorkflow(file),
    jobsOf: (r) => r.name === 'Build' ? coverageJobs('Build').filter((j) => j.name === 'build')
      : r.name === 'Playwright Tests' ? MATRIX_JOBS.filter((j) => j.name !== 'Run TLS tests (FalkorDB 6.x)') : coverageJobs(r.name),
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Run TLS tests \(FalkorDB 6\.x\)/);
});

test('gate: a matrix base cannot be downgraded to legacy jobs', async () => {
  const missing = world({
    runs: ALL_DONE,
    workflowOf: (file, ref) => ref === 'base-sha' && file.endsWith('/playwright.yml') ? MATRIX_WORKFLOW : legacyWorkflow(file),
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Smoke tests \(FalkorDB 4\.x\)/);
});

test('gate: the current base tip prevents stale PR metadata from downgrading matrix requirements', async () => {
  const stale = world({
    baseTip: 'new-base-sha',
    runs: ALL_DONE,
    workflowOf: (file, ref) => ref === 'new-base-sha' && file.endsWith('/playwright.yml')
      ? MATRIX_WORKFLOW : legacyWorkflow(file),
  });
  assert.equal(await gate(stale.args), false);
  assert.match(stale.posted[0], /Smoke tests \(FalkorDB 4\.x\)/);
});

test('gate: failure to resolve the current base tip fails closed', async () => {
  const unavailable = world({ runs: ALL_DONE, baseTip: Object.assign(new Error('base unavailable'), { status: 503 }) });
  await assert.rejects(gate(unavailable.args), /base unavailable/);
});

test('gate: a missing trusted base workflow fails closed', async () => {
  const missing = world({
    runs: ALL_DONE,
    workflowOf: (file, ref) => {
      if (ref === 'base-sha' && file.endsWith('/playwright.yml')) {
        throw Object.assign(new Error('base workflow not found'), { status: 404 });
      }
      return legacyWorkflow(file);
    },
  });
  await assert.rejects(gate(missing.args), /base workflow not found/);
});

test('gate: relevant workflow changes during evaluation do not produce a success', async () => {
  const advancing = world({
    runs: ALL_DONE, baseTip: ['base-sha', 'new-base-sha'],
    workflowOf: (file, ref) => legacyWorkflow(file) + (ref === 'new-base-sha' ? '\n# changed' : ''),
  });
  await assert.rejects(gate(advancing.args), /base branch changed/);
  assert.ok(advancing.posted.every((status) => !status.includes('success:')));
});

test('gate: unrelated base advancement does not invalidate coverage', async () => {
  const advancing = world({ runs: ALL_DONE, baseTip: ['base-sha', 'new-base-sha'] });
  assert.equal(await gate(advancing.args), true);
  assert.match(advancing.posted[1], /success:/);
});

test('gate: unrelated base advancement between statuses does not invalidate coverage', async () => {
  const advancing = world({ runs: ALL_DONE, baseTip: ['base-sha', 'base-sha', 'new-base-sha'] });
  assert.equal(await gate(advancing.args), true);
  assert.match(advancing.posted[1], /success:/);
});

test('gate: PR retargeting invalidates statuses before and after project publication', async () => {
  for (const prBase of [['main'], ['staging', 'staging', 'main']]) {
    const retargeted = world({ runs: ALL_DONE, prBase });
    await assert.rejects(gate(retargeted.args), /base branch changed/);
    assert.ok(!retargeted.posted.some((status) => status.startsWith('coverage/patch success:')));
    if (retargeted.posted.some((status) => status.startsWith('coverage/project success:'))) {
      assert.match(retargeted.posted.at(-1), /coverage\/project error:/);
    }
  }
});

test('gate: a workflow change after project status invalidates both statuses', async () => {
  const advancing = world({
    runs: ALL_DONE, baseTip: ['base-sha', 'base-sha', 'new-base-sha'],
    workflowOf: (file, ref) => legacyWorkflow(file) + (ref === 'new-base-sha' ? '\n# changed' : ''),
  });
  await assert.rejects(gate(advancing.args), /base branch changed/);
  assert.match(advancing.posted.at(-1), /coverage\/project (error|failure):/);
  assert.match(advancing.posted.at(-2), /coverage\/patch (error|failure):/);
  assert.ok(!advancing.posted.some((status) => status.startsWith('coverage/patch success:')));
});

test('gate: failure to invalidate patch does not prevent project invalidation', async () => {
  const advancing = world({
    runs: ALL_DONE, baseTip: ['base-sha', 'base-sha', 'new-base-sha'],
    workflowOf: (file, ref) => legacyWorkflow(file) + (ref === 'new-base-sha' ? '\n# changed' : ''),
  });
  const post = advancing.args.post;
  advancing.args.post = async (context, status) => {
    if (context === 'coverage/patch' && status.state === 'error') throw new Error('patch status unavailable');
    await post(context, status);
  };
  await assert.rejects(gate(advancing.args), /base branch changed/);
  assert.match(advancing.posted.at(-1), /coverage\/project error:/);
});

test('gate: malformed base branch response reports an explicit error', async () => {
  for (const branchResponse of [{}, { commit: { sha: {} } }]) {
    const malformed = world({ runs: ALL_DONE, branchResponse });
    await assert.rejects(gate(malformed.args), /GitHub returned no base branch commit/);
  }
});

test('gate: a versioned desktop job cannot enable the server matrix', async () => {
  const legacy = world({
    runs: ALL_DONE,
    jobsOf: (r) => r.name === 'Desktop app'
      ? [...coverageJobs(r.name), job('Desktop build (FalkorDB 4.x)', [])]
      : coverageJobs(r.name),
  });
  assert.equal(await gate(legacy.args), true);
});

test('gate: base-only workflow changes do not override the 300-file trigger limit', async () => {
  const legacy = world({
    files: [...Array.from({ length: 300 }, (_, i) => `docs/${i}.md`), 'app/graph/page.tsx'],
    runs: [run('Build')],
    workflowOf: (file, ref) => legacyWorkflow(file) + (ref === 'base-sha' ? '\n# base-only change' : ''),
    uploads: [[fresh('unit', ['unit']), fresh('smoke', ['smoke']), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(legacy.args), true);
});

test('gate: renaming a base workflow cannot bypass the 300-file safeguard', async () => {
  const renamed = '.github/workflows/renamed-playwright.yml';
  const missing = world({
    files: [...Array.from({ length: 299 }, (_, i) => `docs/${i}.md`), 'app/graph/page.tsx', renamed],
    renamedFrom: { [renamed]: '.github/workflows/playwright.yml' },
    runs: [run('Build')],
    workflowOf: (file, ref) => ref === SHA && file.endsWith('/playwright.yml')
      ? 'name: Playwright Tests\non:\n  pull_request:\n    paths-ignore:\n      - "**"\njobs:\n'
      : legacyWorkflow(file),
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Playwright Tests never ran/);
});

test('gate: the PR-files API cap cannot hide a workflow change', async () => {
  const missing = world({
    files: [...Array.from({ length: 2999 }, (_, i) => `docs/${i}.md`), 'app/graph/page.tsx'],
    runs: [run('Build')],
    workflowOf: (file, ref) => ref === SHA && file.endsWith('/playwright.yml')
      ? 'name: Playwright Tests\non:\n  pull_request:\n    paths-ignore:\n      - "**"\njobs:\n'
      : legacyWorkflow(file),
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Playwright Tests never ran/);
});

test('gate: an omitted workflow change at the PR-files cap cannot evade ignored paths', async () => {
  const filtered = 'name: Playwright Tests\non:\n  pull_request:\n    paths-ignore:\n      - "**/*.md"\njobs:\n';
  const missing = world({
    files: Array.from({ length: 3000 }, (_, i) => `docs/${i}.md`),
    runs: [run('Build')],
    workflowOf: (file, ref) => file.endsWith('/playwright.yml')
      ? filtered + (ref === SHA ? '# changed\n' : '') : legacyWorkflow(file),
    uploads: [[fresh('unit', ['unit']), fresh('smoke', ['smoke']), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Playwright Tests never ran/);
});

test('gate: a deleted workflow cannot hide beyond the PR-files API cap', async () => {
  const missing = world({
    files: Array.from({ length: 3000 }, (_, i) => `docs/${i}.md`),
    runs: [run('Build')],
    workflowOf: (file, ref) => {
      if (file.endsWith('/playwright.yml')) {
        if (ref === SHA) throw Object.assign(new Error('head workflow not found'), { status: 404 });
        return 'name: Playwright Tests\non:\n  pull_request:\n    paths-ignore:\n      - "**/*.md"\njobs:\n';
      }
      return legacyWorkflow(file);
    },
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Playwright Tests never ran/);
});

test('gate: trusted matrix smoke remains recognized with valid alternate indentation', async () => {
  const filtered = MATRIX_WORKFLOW.replace('  pull_request:\n', '  pull_request:\n    paths-ignore:\n      - "**/*.md"\n');
  const reindented = filtered.replace(/^( +)/gm, (spaces) => spaces + spaces);
  const skipped = world({
    files: ['README.md'], runs: [run('Build')],
    workflowOf: (file) => file.endsWith('/playwright.yml') ? reindented : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), carried('smoke'), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(skipped.args), true);
});

test('gate: a nested name cannot make a legacy job a matrix job', async () => {
  for (const key of ['env', '"env"', "'env'"]) {
    const legacy = world({
      runs: ALL_DONE,
      workflowOf: (file) => file.endsWith('/playwright.yml')
        ? `name: Playwright Tests\non:\n  pull_request:\njobs:\n  other:\n    ${key}:\n      name: \${{ matrix.falkordb }}\n    name: Legacy job\n`
        : legacyWorkflow(file),
    });
    assert.equal(await gate(legacy.args), true, key);
  }
});

test('gate: unrelated FalkorDB matrix jobs do not change legacy coverage requirements', async () => {
  for (const [target, name] of [
    ['nextjs.yml', 'Diagnostics (FalkorDB ${{ matrix.falkordb }}.x)'],
    ['playwright.yml', 'Diagnostics (FalkorDB ${{ matrix.falkordb }}.x)'],
    ['nextjs.yml', 'Smoke tests (FalkorDB ${{ matrix.falkordb }}.x)'],
  ]) {
    const legacy = world({
      runs: ALL_DONE,
      workflowOf: (file) => legacyWorkflow(file)
        + (file.endsWith(`/${target}`) ? `\n  diagnostics:\n    name: ${name}\n` : ''),
    });
    assert.equal(await gate(legacy.args), true, `${target}: ${name}`);
  }
});

test('gate: a matching name without matrix coverage remains legacy', async () => {
  const legacy = world({
    runs: ALL_DONE,
    workflowOf: (file) => legacyWorkflow(file)
      + (file.endsWith('/playwright.yml')
        ? '\n  diagnostics:\n    name: Smoke tests (FalkorDB ${{ matrix.falkordb }}.x)\n' : ''),
  });
  assert.equal(await gate(legacy.args), true);
});

test('gate: an unrelated matrix job with a Codecov upload remains legacy', async () => {
  const legacy = world({
    runs: ALL_DONE,
    workflowOf: (file) => legacyWorkflow(file) + (file.endsWith('/playwright.yml') ? `
  diagnostics:
    name: Smoke tests (FalkorDB \${{ matrix.falkordb }}.x)
    strategy:
      matrix:
        falkordb: [4, 6]
    steps:
      - name: Run diagnostics
      - uses: codecov/codecov-action@v7
        with:
          flags: diagnostics
          name: diagnostics
` : ''),
  });
  assert.equal(await gate(legacy.args), true);
});

test('gate: incomplete matrix coverage shapes fail closed', async () => {
  for (const [remove, replace] of [
    ['      - name: Run smoke tests against FalkorDB\n', ''],
    ['      - uses: codecov/codecov-action@v7', '      - uses: actions/upload-artifact@v4'],
    ['          flags: smoke', '          flags: e2e'],
  ]) {
    const incomplete = world({
      runs: ALL_DONE,
      workflowOf: (file) => file.endsWith('/playwright.yml')
        ? MATRIX_WORKFLOW.replace(remove, replace) : legacyWorkflow(file),
    });
    await assert.rejects(gate(incomplete.args), /Unrecognized FalkorDB matrix coverage job/);
  }
});

test('a failed expansion check fails its smoke job, although the coverage report after it was built', () => {
  const playwright = run('Playwright Tests');
  const failedWith = (failedStep) => unsuccessful([playwright.name], [playwright], new Map([[playwright.id,
    MATRIX_JOBS.map((j) => j.name !== 'Smoke tests (FalkorDB 6.x)' ? j
      : { ...j, steps: j.steps.map((s) => ({ ...s, conclusion: s.name === failedStep ? 'failure' : 'success' })) })]]),
  { [playwright.name]: { jobs: MATRIX_PLAYWRIGHT } });
  assert.deepEqual(failedWith(undefined), []);
  assert.deepEqual(failedWith('Verify expansion against disposable FalkorDB'), ['Playwright Tests: Smoke tests (FalkorDB 6.x)']);
});

test('gate: alternate matrix names cannot downgrade coverage to legacy', async () => {
  const alternate = MATRIX_WORKFLOW
    .replaceAll('name: Smoke tests (FalkorDB ${{ matrix.falkordb }}.x)', "name: ${{ format('Smoke tests (FalkorDB {0}.x)', matrix.falkordb) }}")
    .replaceAll('name: Run tests (FalkorDB ${{ matrix.falkordb }}.x, shard ${{ matrix.shard }}/6)', 'name: >-\n      Run matrix shard')
    .replaceAll('name: Run stateless tests (FalkorDB ${{ matrix.falkordb }}.x)', 'name: Matrix stateless')
    .replaceAll('name: Run TLS tests (FalkorDB ${{ matrix.falkordb }}.x)', 'name: Matrix TLS')
    .replaceAll('name: Run cluster tests (FalkorDB ${{ matrix.falkordb }}.x)', 'name: Matrix cluster')
    .replaceAll('name: Run smoke tests against local docker build (FalkorDB ${{ matrix.falkordb }}.x)', 'name: Matrix docker');
  const missing = world({
    runs: ALL_DONE,
    workflowOf: (file) => file.endsWith('/playwright.yml') ? alternate : legacyWorkflow(file),
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Smoke tests \(FalkorDB 4\.x\)/);
});

test('gate: a comment mentioning the matrix does not change legacy requirements', async () => {
  const legacy = world({
    runs: ALL_DONE,
    workflowOf: (file) => `${legacyWorkflow(file)}\n# Future: matrix.falkordb\n`,
  });
  assert.equal(await gate(legacy.args), true);
});

test('gate: an inline comment mentioning matrix does not change legacy requirements', async () => {
  const legacy = world({
    runs: ALL_DONE,
    workflowOf: (file) => legacyWorkflow(file)
      .replace(/^name: (.*)$/m, 'name: $1 # matrix.falkordb')
      .replace(/^    name: (.+)$/m, '    name: "$1 # ordinary text" # ${{ matrix.falkordb }}'),
  });
  assert.equal(await gate(legacy.args), true);
});

test('gate: quoted hashes do not mask genuine matrix job names', async () => {
  const matrix = world({
    runs: ALL_DONE,
    workflowOf: (file) => file.endsWith('/playwright.yml')
      ? MATRIX_WORKFLOW.replace('name: Smoke tests (FalkorDB ${{ matrix.falkordb }}.x)', 'name: "Smoke tests (FalkorDB ${{ matrix.falkordb }}.x)" # quoted # comment')
      : legacyWorkflow(file),
    jobsOf: (r) => r.name === 'Playwright Tests' ? MATRIX_JOBS : coverageJobs(r.name, r.conclusion),
    uploads: [MATRIX_UPLOADS],
  });
  assert.equal(await gate(matrix.args), true);
});

test('gate: matrix e2e jobs require matrix coverage even if smoke is removed', async () => {
  const missing = world({
    runs: ALL_DONE,
    workflowOf: (file) => file.endsWith('/playwright.yml')
      ? MATRIX_WORKFLOW.replace('name: Smoke tests (FalkorDB ${{ matrix.falkordb }}.x)', 'name: Legacy smoke')
      : legacyWorkflow(file),
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Smoke tests \(FalkorDB 4\.x\)/);
});

test('gate: a trusted path-filtered matrix may carry smoke on a skipped workflow', async () => {
  const filtered = MATRIX_WORKFLOW.replace('  pull_request:\n', '  pull_request:\n    paths-ignore:\n      - "**/*.md"\n');
  const skipped = world({
    files: ['README.md'],
    runs: [run('Build')],
    workflowOf: (file) => file.endsWith('/playwright.yml') ? filtered : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), carried('smoke'), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(skipped.args), true);
  const noSmoke = world({
    files: ['README.md'],
    runs: [run('Build')],
    workflowOf: (file) => file.endsWith('/playwright.yml') ? filtered : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(noSmoke.args), false);
  assert.match(noSmoke.posted[0], /No smoke coverage/);
  const unrelatedSmoke = world({
    files: ['README.md'],
    runs: [run('Build')],
    workflowOf: (file) => file.endsWith('/playwright.yml') ? filtered : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), fresh('unrelated', ['smoke']), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(unrelatedSmoke.args), false);
  assert.match(unrelatedSmoke.posted[0], /No carried-forward smoke coverage/);
});

test('gate: an e2e job named smoke-tests cannot authorize carried smoke', async () => {
  const filtered = MATRIX_WORKFLOW
    .replace('  pull_request:\n', '  pull_request:\n    paths-ignore:\n      - "**/*.md"\n')
    .replace('Run smoke tests against FalkorDB', 'Run e2e tests')
    .replace('Build the smoke coverage report', 'Build the e2e coverage report')
    .replace('flags: smoke', 'flags: e2e');
  const skipped = world({
    files: ['README.md'], runs: [run('Build')],
    workflowOf: (file) => file.endsWith('/playwright.yml') ? filtered : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), carried('smoke'), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(skipped.args), false);
  assert.match(skipped.posted[0], /Build: smoke-tests/);
});

test('gate: a changed trusted matrix workflow may be skipped when its paths are ignored', async () => {
  const filters = '    paths-ignore:\n      - "**/*.md"\n      - ".github/workflows/**"\n';
  const filtered = MATRIX_WORKFLOW.replace('  pull_request:\n', `  pull_request:\n${filters}`);
  const skipped = world({
    files: ['README.md', '.github/workflows/playwright.yml'], runs: [run('Build')],
    workflowOf: (file, ref) => file.endsWith('/playwright.yml')
      ? filtered + (ref === SHA ? '\n# changed' : '') : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), carried('smoke'), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(skipped.args), true);
  assert.match(skipped.posted[0], /success:/);
});

test('gate: an unfiltered trusted matrix workflow remains required above 300 files', async () => {
  const missing = world({
    files: Array.from({ length: 301 }, (_, i) => `docs/${i}.md`), runs: [run('Build')],
    workflowOf: (file) => file.endsWith('/playwright.yml') ? MATRIX_WORKFLOW : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), carried('smoke'), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Playwright Tests never ran/);
});

test('gate: a changed workflow matching trusted filters cannot downgrade matrix smoke', async () => {
  const filters = '    paths-ignore:\n      - "**/*.md"\n';
  const filteredMatrix = MATRIX_WORKFLOW.replace('  pull_request:\n', `  pull_request:\n${filters}`);
  const filteredLegacy = `name: Playwright Tests\non:\n  pull_request:\n${filters}jobs:\n`;
  const downgraded = world({
    files: ['README.md', '.github/workflows/playwright.yml'], runs: [run('Build')],
    workflowOf: (file, ref) => file.endsWith('/playwright.yml')
      ? (ref === SHA ? filteredLegacy : filteredMatrix) : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), carried('smoke'), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(downgraded.args), false);
  assert.match(downgraded.posted[0], /Playwright Tests never ran/);
});

test('gate: a changed matrix workflow matching trusted filters requires matrix jobs', async () => {
  const filters = '    paths-ignore:\n      - "**/*.md"\n';
  const filtered = MATRIX_WORKFLOW.replace('  pull_request:\n', `  pull_request:\n${filters}`);
  const changed = world({
    files: ['README.md', '.github/workflows/playwright.yml'], runs: [run('Build')],
    workflowOf: (file, ref) => file.endsWith('/playwright.yml')
      ? filtered + (ref === SHA ? '\n# changed' : '') : legacyWorkflow(file),
  });
  assert.equal(await gate(changed.args), false);
  assert.match(changed.posted[0], /Playwright Tests never ran/);
});

test('gate: a PR cannot move smoke to a skipped matrix workflow', async () => {
  const filtered = MATRIX_WORKFLOW.replace('  pull_request:\n', '  pull_request:\n    paths-ignore:\n      - "**/*.md"\n');
  const skipped = world({
    files: ['README.md'],
    runs: [run('Build')],
    workflowOf: (file, ref) => ref === SHA && file.endsWith('/playwright.yml')
      ? filtered : legacyWorkflow(file),
    jobsOf: () => [job('build', ['Run unit tests with coverage', 'Build the unit coverage report'])],
    uploads: [[fresh('unit', ['unit']), carried('smoke'), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(skipped.args), false);
  assert.match(skipped.posted[0], /Build: smoke-tests/);
  const legacySmoke = world({
    files: ['README.md'],
    runs: [run('Build')],
    workflowOf: (file, ref) => ref === SHA && file.endsWith('/playwright.yml')
      ? filtered : legacyWorkflow(file),
    uploads: [[fresh('unit', ['unit']), fresh('smoke', ['smoke']), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(legacySmoke.args), true);
});

test('gate: a PR cannot filter out a matrix required by the trusted base', async () => {
  const filtered = MATRIX_WORKFLOW.replace('  pull_request:\n', '  pull_request:\n    paths-ignore:\n      - "**/*.md"\n');
  const skipped = world({
    files: ['README.md'],
    runs: [run('Build')],
    workflowOf: (file, ref) => file.endsWith('/playwright.yml')
      ? (ref === SHA ? filtered : MATRIX_WORKFLOW) : legacyWorkflow(file),
  });
  assert.equal(await gate(skipped.args), false);
  assert.match(skipped.posted[0], /Playwright Tests never ran/);
  const big = world({
    files: [...Array.from({ length: 299 }, (_, i) => `docs/${i}.md`), 'app/graph/page.tsx', '.github/workflows/playwright.yml'],
    runs: [run('Build')],
    workflowOf: (file, ref) => file.endsWith('/playwright.yml')
      ? (ref === SHA ? filtered.replace('"**/*.md"', '"**"') : MATRIX_WORKFLOW) : legacyWorkflow(file),
  });
  assert.equal(await gate(big.args), false);
  assert.match(big.posted[0], /Playwright Tests never ran/);
});

test('gate: matrix jobs observed in Build cannot bypass absent Playwright coverage', async () => {
  const files = Array.from({ length: 301 }, (_, i) => `docs/${i}.md`);
  const missing = world({
    files,
    runs: [run('Build')],
    jobsOf: () => [...coverageJobs('Build'), job('FalkorDB 4.x', [])],
    uploads: [[fresh('unit', ['unit']), carried('smoke'), carried('e2e'), carried('desktop'), MOBILE]],
  });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /smoke/);
});

test('gate: deleting required workflow files cannot suppress their checks', async () => {
  for (const file of ['nextjs.yml', 'playwright.yml']) {
    const missing = world({
      runs: file === 'nextjs.yml' ? [run('Playwright Tests'), run('Desktop app')] : [run('Build'), run('Desktop app')],
      workflowOf: (path, ref) => {
        if (ref === SHA && path.endsWith(`/${file}`)) throw Object.assign(new Error('not found'), { status: 404 });
        return legacyWorkflow(path);
      },
    });
    assert.equal(await gate(missing.args), false);
    assert.match(missing.posted[0], /never ran/);
  }
});

test('gate: Build is required even beyond GitHub path filter limits', async () => {
  const files = Array.from({ length: 301 }, (_, i) => `docs/${i}.md`);
  const missing = world({ files, runs: [run('Playwright Tests')] });
  assert.equal(await gate(missing.args), false);
  assert.match(missing.posted[0], /Build never ran/);
});

test('gate: pending while a workflow the change triggers is running or not started', async () => {
  const running = world({ runs: [run('Build'), run('Playwright Tests', null, 'in_progress')] });
  assert.equal(await gate(running.args), false);
  assert.deepEqual(running.posted, [
    'coverage/project pending: Waiting for Playwright Tests, Desktop app',
    'coverage/patch pending: Waiting for Playwright Tests, Desktop app',
  ]);
});

test('gate: passes or fails each status against the target once the coverage is complete', async () => {
  const good = world({ runs: ALL_DONE });
  assert.equal(await gate(good.args), true);
  assert.deepEqual(good.posted, [
    'coverage/project success: 96.00% (target 95%)',
    'coverage/patch success: 95.00% (target 95%)',
  ]);
  const low = world({ runs: ALL_DONE, coverage: 40, patch: { hits: 1, misses: 1, partials: 0 } });
  await gate(low.args);
  assert.deepEqual(low.posted, [
    'coverage/project failure: 40.00%, below the 95% target',
    'coverage/patch failure: 50.00%, below the 95% target',
  ]);
});

test('gate: a coverage job that did not succeed fails both statuses', async () => {
  const runs = [run('Build'), run('Playwright Tests', 'failure'), run('Desktop app')];
  const failed = world({
    runs,
    jobsOf: (r) => (r.name === 'Playwright Tests'
      ? coverageJobs(r.name).map((j) => (j.name === 'Run TLS tests' ? job(j.name, j.steps.map((s) => s.name), 'failure') : j))
      : coverageJobs(r.name)),
  });
  assert.equal(await gate(failed.args), false);
  assert.deepEqual(failed.posted, [
    'coverage/project failure: Playwright Tests: Run TLS tests did not succeed: the coverage is incomplete',
    'coverage/patch failure: Playwright Tests: Run TLS tests did not succeed: the coverage is incomplete',
  ]);
  // A cancelled run: every coverage job, cut to GitHub's 140 characters.
  const cancelled = world({ runs: [run('Build'), run('Playwright Tests', 'cancelled'), run('Desktop app')] });
  assert.equal(await gate(cancelled.args), false);
  assert.match(cancelled.posted[0], /^coverage\/project failure: Playwright Tests: Run tests \(shard 1\/6\), Playwright Tests: Run tests \(shard 2\/6\)/);
  assert.equal(cancelled.posted[0].length, 'coverage/project failure: '.length + 140);
});

test('gate: a failure outside the coverage jobs leaves the coverage complete', async () => {
  // Packaging failed on Windows (a 504 from electron-builder's download),
  // the security scan failed, but every coverage-producing step succeeded.
  const runs = [run('Build', 'failure'), run('Playwright Tests', 'failure'), run('Desktop app', 'failure')];
  const extra = {
    Build: job('security-scan', ['Run Trivy vulnerability scanner'], 'failure'),
    'Desktop app': job('build (windows-latest)', ['Run desktop tests', 'Build installers'], 'failure'),
  };
  const unrelated = world({ runs, jobsOf: (r) => [...coverageJobs(r.name), ...(extra[r.name] ? [extra[r.name]] : [])] });
  assert.equal(await gate(unrelated.args), true);
  assert.deepEqual(unrelated.posted, [
    'coverage/project success: 96.00% (target 95%)',
    'coverage/patch success: 95.00% (target 95%)',
  ]);
});

test("gate: one coverage job's lost upload fails, its flag uploaded by the others", async () => {
  // Uploads no longer fail their job, so the gate is what catches one lost.
  const lost = world({ runs: ALL_DONE, uploads: [FRESH.filter((u) => u.name !== 'e2e-cluster')] });
  assert.equal(await gate(lost.args), false);
  assert.deepEqual(lost.posted, [
    'coverage/project failure: No e2e-cluster upload for this commit: the coverage is incomplete',
    'coverage/patch failure: No e2e-cluster upload for this commit: the coverage is incomplete',
  ]);
});

test('gate: missing Docker coverage is not hidden by other E2E uploads', async () => {
  const lost = world({ runs: ALL_DONE, uploads: [FRESH.filter((u) => u.name !== 'e2e-docker')] });
  assert.equal(await gate({ ...lost.args, deadline: 40_000 }), false);
  assert.deepEqual(lost.sleeps, [20_000, 20_000]);
  assert.deepEqual(lost.posted, [
    'coverage/project failure: No e2e-docker upload for this commit: the coverage is incomplete',
    'coverage/patch failure: No e2e-docker upload for this commit: the coverage is incomplete',
  ]);
});

test('gate: waits for a delayed required Docker upload even when visible uploads are settled', async () => {
  const delayed = world({
    runs: ALL_DONE,
    uploads: [FRESH.filter((u) => u.name !== 'e2e-docker'), FRESH],
  });
  assert.equal(await gate(delayed.args), true);
  assert.deepEqual(delayed.sleeps, [20_000]);
  assert.match(delayed.posted[0], /success: 96.00%/);
});

test('gate: removing Docker collection cannot disable its coverage requirement', async () => {
  const legacy = world({
    runs: ALL_DONE,
    uploads: [FRESH.filter((u) => u.name !== 'e2e-docker')],
    workflowOf: (file) => legacyWorkflow(file).replace(
      /^      # Keep the shipped-image smoke check above\.[\s\S]*?(?=      - name: Collect container logs)/m, '',
    ),
    jobsOf: (r) => coverageJobs(r.name).map((j) => j.name === 'Run smoke tests against local docker build'
      ? job(j.name, ['Run smoke Playwright tests against local docker build'])
      : j),
  });
  assert.equal(await gate(legacy.args), false);
  assert.match(legacy.posted[0], /failure: Playwright Tests: Run smoke tests against local docker build/);
});

test('gate: failed Docker recording or mapping fails both coverage statuses', async () => {
  for (const step of ['Record existing docker smoke tests', 'Collect docker coverage and exact build artifacts']) {
    const failed = world({
      runs: ALL_DONE,
      jobsOf: (r) => coverageJobs(r.name).map((j) =>
        j.name === 'Run smoke tests against local docker build'
          ? { ...j, steps: j.steps.map((s) => s.name === step ? { ...s, conclusion: 'failure' } : s) }
          : j),
    });
    assert.equal(await gate(failed.args), false);
    assert.deepEqual(failed.posted, [
      'coverage/project failure: Playwright Tests: Run smoke tests against local docker build did not succeed: the coverage is incomplete',
      'coverage/patch failure: Playwright Tests: Run smoke tests against local docker build did not succeed: the coverage is incomplete',
    ]);
  }
});

test("gate: a flag with only an earlier commit's coverage fails", async () => {
  const carriedE2e = carried('e2e');
  const stale = world({ runs: ALL_DONE, uploads: [[fresh('unit', ['unit']), fresh('smoke', ['smoke']), carriedE2e, fresh('desktop', ['desktop']), MOBILE]] });
  assert.equal(await gate(stale.args), false);
  assert.deepEqual(stale.posted, [
    'coverage/project failure: No e2e coverage was uploaded for this commit',
    'coverage/patch failure: No e2e coverage was uploaded for this commit',
  ]);
});

test('gate: waits out Codecov processing and its passing errors', async () => {
  const busy = Object.assign(new Error('503'), { status: 503 });
  const processing = [...FRESH.slice(0, 3), { ...fresh('desktop', ['desktop']), state: 'uploaded' }];
  const slow = world({ runs: ALL_DONE, uploads: [busy, processing, FRESH] });
  assert.equal(await gate(slow.args), true);
  assert.deepEqual(slow.sleeps, [20_000, 20_000]);
  assert.equal(slow.posted[0], 'coverage/project success: 96.00% (target 95%)');
});

test('gate: a missing total is an error, not a pass', async () => {
  await assert.rejects(gate(world({ runs: ALL_DONE, coverage: null }).args), /no coverage total/);
  await assert.rejects(gate(world({ runs: ALL_DONE, patch: null }).args), /no report of the commit/);
});

test('gate: leaves the patch to a newer head, and gates a push on the project only', async () => {
  const moved = world({ runs: ALL_DONE, githubHead: 'newer' });
  assert.equal(await gate(moved.args), true);
  assert.deepEqual(moved.posted, ['coverage/project success: 96.00% (target 95%)']);
  const push = world({ pr: null, files: ['README.md'], runs: [run('Build', 'success', 'completed', 'push')], uploads: [[...FRESH.slice(0, 2), carried('e2e'), carried('desktop'), MOBILE]] });
  assert.equal(await gate(push.args), true);
  assert.deepEqual(push.posted, ['coverage/project (push) success: 96.00% (target 95%)']);
});

test('gate: retries a passing Codecov error on the report call', async () => {
  const flaky = world({ runs: ALL_DONE, reportErrors: [Object.assign(new Error('503'), { status: 503 })] });
  assert.equal(await gate(flaky.args), true);
  assert.deepEqual(flaky.posted, [
    'coverage/project success: 96.00% (target 95%)',
    'coverage/patch success: 95.00% (target 95%)',
  ]);
  assert.deepEqual(flaky.sleeps, [20_000]);
});

test('retries only what may pass on its own, a bounded number of times', async () => {
  const errors = (status) => Object.assign(new Error(String(status)), { status });
  assert.ok(transient(errors(503)) && transient(errors(429)) && transient(new Error('fetch failed')));
  assert.ok(!transient(errors(404)) && !transient(errors(401)) && !transient(errors(403)));
  // Codecov's own GitHub quota, as its API reports it.
  const limited = Object.assign(new Error('GET https://api.codecov.io/x: 403 {"detail":"Github API rate limit error: Forbidden"}'), { status: 403 });
  assert.ok(transient(limited));
  let calls = 0;
  await assert.rejects(retry(async () => { calls += 1; throw errors(404); }, async () => {}), /404/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(retry(async () => { calls += 1; throw errors(502); }, async () => {}, 3), /502/);
  assert.equal(calls, 3);
});

test('posts statuses, counting a verdict only once GitHub accepted it', async () => {
  const error = (status) => Object.assign(new Error(String(status)), { status });
  const sent = [];
  const answers = [error(503), undefined, error(403)];
  const gh = async (path, { body }) => {
    const answer = answers.shift();
    if (answer) throw answer;
    sent.push(`${path} ${body.context} ${body.state} ${body.target_url}`);
    return {};
  };
  const sleeps = [];
  const { post, decided } = statusPoster({ gh, sha: SHA, targetUrl: () => 'https://codecov.test/x', sleep: async (ms) => { sleeps.push(ms); } });

  // A passing error is retried, and the accepted verdict counts.
  await post('coverage/project', { state: 'success', description: 'ok' });
  assert.deepEqual(sent, [`statuses/${SHA} coverage/project success https://codecov.test/x`]);
  assert.deepEqual(sleeps, [20_000]);
  // A refused verdict does not count.
  await assert.rejects(post('coverage/patch', { state: 'failure', description: 'low' }), /403/);
  assert.deepEqual([...decided], ['coverage/project']);
  // Pending is not a verdict.
  await post('coverage/patch', { state: 'pending', description: 'waiting' });
  assert.deepEqual([...decided], ['coverage/project']);
});

test('marks error on the statuses a failed gate gave no verdict, keeping those it did', async () => {
  const posted = [];
  const post = async (context, { state, description }) => {
    posted.push(`${context} ${state}: ${description}`);
    if (context === 'coverage/patch') throw new Error('posting failed too');
  };
  await postFailure({
    post, decided: new Set(['coverage/project']), contexts: ['coverage/project', 'coverage/patch'], error: new Error('Codecov is down'),
  });
  assert.deepEqual(posted, ['coverage/patch error: The coverage gate failed: Codecov is down']);
});

test('gate: every wait shares one deadline, inside the job timeout', async () => {
  assert.ok(BUDGET_MS < 30 * 60_000, 'the Coverage status job stops at 30 minutes');
  // Codecov failing every call: retries stop at the deadline, not after
  // each loop's own limit.
  const down = Object.assign(new Error('503'), { status: 503 });
  const outage = world({ runs: ALL_DONE, uploads: Array(200).fill(down) });
  await assert.rejects(gate({ ...outage.args, deadline: 3 * 60_000 }), /in time/);
  assert.ok(outage.sleeps.reduce((a, b) => a + b, 0) <= 3 * 60_000);
  // A retry gives up when the time left has no room for another wait.
  let left = 50_000;
  let calls = 0;
  await assert.rejects(retry(async () => { calls += 1; throw down; }, async (ms) => { left -= ms; }, 10, () => left), /503/);
  // 50s: fails, waits 20s; 30s: fails, waits; 10s: fails, no room to wait.
  assert.equal(calls, 3);
});

test('gate: past 300 changed files, trusts the runs GitHub started', async () => {
  // GitHub filters on the first 300 files only, so it may not have started
  // Playwright for this change: the gate must not wait for it forever.
  const files = [...Array(300).fill('docs/a.md').map((f, i) => `docs/${i}.md`), 'app/graph/page.tsx'];
  const big = world({ files, runs: [run('Build')], uploads: [[...FRESH.slice(0, 2), carried('e2e'), carried('desktop'), MOBILE]] });
  assert.equal(await gate(big.args), true);
  assert.equal(big.posted[0], 'coverage/project success: 96.00% (target 95%)');
});

test("reads the head's changed lines from a unified diff", () => {
  const patch = [
    '@@ -1,3 +1,4 @@',
    ' keep 1',
    '-gone',
    '+new 2',
    '+new 3',
    ' keep 4',
    '@@ -10,2 +11,3 @@ function x() {',
    ' keep 11',
    '-old last line',
    '\\ No newline at end of file',
    '+changed 12',
    '+added 13',
  ].join('\n');
  assert.deepEqual([...changedLines(patch)], [2, 3, 12, 13]);
  assert.deepEqual([...changedLines('')], []);
  // No diff (GitHub leaves out a too-large one): every line counts.
  assert.equal(changedLines(undefined), 'all');
});

test("totals the changed lines the commit's coverage counts", () => {
  const report = [
    { name: 'lib/a.ts', line_coverage: [[1, 0], [2, 1], [3, 2], [9, 1]] },
    { name: 'lib/big.ts', line_coverage: [[1, 0], [2, 1]] },
    { name: 'lib/gone.ts', line_coverage: [[1, 1]] },
  ];
  assert.deepEqual(patchTotals([
    // Changes lines 1-3 and a comment on 4 (which coverage does not count).
    { filename: 'lib/a.ts', status: 'modified', patch: '@@ -0,0 +1,4 @@\n+a\n+b\n+c\n+// d' },
    // A diff too large for GitHub to send: every coverable line.
    { filename: 'lib/big.ts', status: 'modified' },
    // Removed: GitHub may send no diff, which would otherwise mean every line.
    { filename: 'lib/gone.ts', status: 'removed' },
    // Not source the coverage counts.
    { filename: 'README.md', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
  ], report), { hits: 2, misses: 2, partials: 1 });
});

test('gate: fails a workflow that never ran once every run has finished, rather than wait for it', async () => {
  // Every run of the trigger finished and Playwright never started (a pull
  // request moved to staging, say): no event will start it.
  // (CodeQL, still running, is not a coverage workflow: it does not count.)
  const done = world({ runs: [run('Build'), run('Desktop app'), run('CodeQL', null, 'in_progress')] });
  assert.equal(await gate(done.args), false);
  assert.deepEqual(done.posted, [
    'coverage/project failure: Playwright Tests never ran for this commit: push a commit or reopen the pull request',
    'coverage/patch failure: Playwright Tests never ran for this commit: push a commit or reopen the pull request',
  ]);
  // While a run is still going, the others may yet show up: wait.
  const early = world({ runs: [run('Build'), run('Desktop app', null, 'in_progress')] });
  await gate(early.args);
  assert.match(early.posted[0], /pending: Waiting for Desktop app, Playwright Tests/);
  assert.deepEqual(notStarted(['Build', 'Playwright Tests'], [run('Build'), run('Playwright Tests', null, 'in_progress')]), []);
});


test('gate: fails a pull request moved to another base until it is tested against it', async () => {
  const moved = { event: 'base_ref_changed', created_at: '2026-11-05T11:00:00Z' };
  // Every run finished and passed, but was made against the old base (a
  // re-run of it would be too).
  const stale = world({ runs: ALL_DONE, timeline: [{ event: 'labeled', created_at: '2026-11-05T12:00:00Z' }, moved] });
  assert.equal(await gate(stale.args), false);
  const description = 'Moved to staging: its coverage was measured against the old base. Push a commit or reopen the pull request';
  assert.deepEqual(stale.posted, [`coverage/project failure: ${description}`, `coverage/patch failure: ${description}`]);
  // A push (or reopen) since the move made new runs: gated as usual.
  const later = '2026-11-05T11:30:00Z';
  const retested = world({
    runs: [run('Build', 'success', 'completed', 'pull_request', later), run('Playwright Tests', 'success', 'completed', 'pull_request', later),
      run('Desktop app', 'success', 'completed', 'pull_request', later)],
    // A label added since is not a move.
    timeline: [moved, { event: 'labeled', created_at: '2026-11-05T12:00:00Z' }],
  });
  assert.equal(await gate(retested.args), true);
  assert.equal(retested.posted[0], 'coverage/project success: 96.00% (target 95%)');
});


test('finds a move to another base after the coverage runs were made', () => {
  const runs = [run('Build', 'success', 'completed', 'pull_request', '2026-11-05T10:00:00Z')];
  const moved = (at) => [{ event: 'base_ref_changed', created_at: at }];
  assert.equal(movedSince(moved('2026-11-05T11:00:00Z'), runs, ['Build']), '2026-11-05T11:00:00Z');
  assert.equal(movedSince(moved('2026-11-05T09:00:00Z'), runs, ['Build']), undefined);
  assert.equal(movedSince([], runs, ['Build']), undefined);
  // GitHub's own move, when the base branch was merged and deleted.
  assert.equal(movedSince([{ event: 'automatic_base_change_succeeded', created_at: '2026-11-05T11:00:00Z' }], runs, ['Build']), '2026-11-05T11:00:00Z');
  // Moved, then moved again after the runs: the last move counts.
  assert.equal(movedSince([...moved('2026-11-05T09:00:00Z'), ...moved('2026-11-05T11:00:00Z')], runs, ['Build']), '2026-11-05T11:00:00Z');
});

test("gate: fails a flag with no coverage at all, so its code is not left out of the total", async () => {
  // Mobile was not triggered, and no earlier commit has its coverage to carry.
  const none = world({ runs: ALL_DONE, uploads: [FRESH.filter((u) => u !== MOBILE)] });
  assert.equal(await gate(none.args), false);
  assert.deepEqual(none.posted, [
    'coverage/project failure: No mobile coverage for this commit, uploaded or carried forward',
    'coverage/patch failure: No mobile coverage for this commit, uploaded or carried forward',
  ]);
  assert.deepEqual(absentFlags(FRESH), []);
  // An upload Codecov could not process is no coverage.
  assert.deepEqual(absentFlags([...FRESH.filter((u) => u !== MOBILE), { ...MOBILE, state: 'error' }]), ['mobile']);
});
