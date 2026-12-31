// Browser-side code coverage for the e2e suite. When E2E_COVERAGE_DIR is set,
// every Chromium page records V8 JavaScript coverage, saved to that dir before
// each goto or reload and when the page or its context closes; .github/scripts/coverage-report.mjs maps it
// back to the sources through the build's source maps. Firefox has no
// coverage API, so its pages run unrecorded.
//
// Pages come from three places, and each one is tracked:
// - BrowserWrapper calls trackContext() on the context it creates.
// - Specs that use Playwright's `page`, `context` or `browser` fixtures import
//   `test` from here: its `browser` tracks every context made from it.
// - Anything else calls trackContext() on the context it creates.

import { test as base, type BrowserContext, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'crypto';
import { linkSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import path from 'path';

const dir = process.env.E2E_COVERAGE_DIR;

const recording = new Map<Page, Promise<void>>();
type CapturedSource = { source: string } | { error: unknown };
const sources = new WeakMap<Page, Map<string, Promise<CapturedSource>>>();

// The chunk URLs whose source this worker has saved.
const savedSources = new Set<string>();
const trackedContexts = new WeakSet<BrowserContext>();
const checkpoints = new WeakMap<Page, Promise<void>>();
const closing = new WeakSet<Page>();

function recordFailure(error: unknown) {
    console.error("Browser coverage collection failed:", error);
    if (!dir) throw new Error("Coverage directory is not configured");
    mkdirSync(dir, { recursive: true });
    writeWhole(path.join(dir, `browser-error-${randomUUID()}.json`), JSON.stringify({
        message: error instanceof Error ? error.message : String(error),
    }));
}

/**
 * Writes `data` whole under a temporary name and only then gives it its real
 * one, so the report never reads a file a crashed write left half done.
 */
function writeWhole(file: string, data: string) {
    const tmp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, file);
}

/** Stops recording `page` and saves its coverage of the app's chunks. */
async function save(page: Page) {
    const started = recording.get(page);
    if (!started || page.isClosed()) return;
    recording.delete(page);
    await started;
    // A popup can close while its recording is still starting: nothing to stop or save.
    if (page.isClosed()) {
        sources.delete(page);
        return;
    }
    const entries = (await page.coverage.stopJSCoverage())
        .filter(({ url }) => url.includes('/_next/static/'));
    const capturedSources = sources.get(page);
    sources.delete(page);
    if (!dir || !entries.length) return;
    mkdirSync(dir, { recursive: true });
    // The chunks are content-hashed, so a URL always serves the same source:
    // save each source once, not once per page. Linking the complete file into
    // place fails if another worker already saved it, and never replaces it.
    for (const entry of entries) {
        const { url } = entry;
        if (savedSources.has(url)) continue;
        const file = path.join(dir, `browser-source-${createHash('sha1').update(url).digest('hex')}.js`);
        let source = entry.source;
        if (source === undefined) {
            const captured = await capturedSources?.get(url);
            // Another worker may save this chunk any moment now, so a missing
            // source is not judged here: the report rejects the run if it is
            // still missing once every worker is done (validateBrowserCoverage).
            if (!captured || 'error' in captured) continue;
            source = captured.source;
        }
        const tmp = `${file}.${randomUUID()}.tmp`;
        writeFileSync(tmp, source);
        try {
            linkSync(tmp, file);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        } finally {
            unlinkSync(tmp);
        }
        savedSources.add(url);
    }
    const data = entries.map(({ url, scriptId, functions }) => ({ url, scriptId, functions }));
    writeWhole(path.join(dir, `browser-${randomUUID()}.json`), JSON.stringify(data));
}

function start(page: Page) {
    // A popup the app opens and closes at once can close before recording starts; it has no coverage to lose.
    recording.set(page, page.coverage.startJSCoverage({ resetOnNavigation: false }).catch((error: unknown) => {
        if (!page.isClosed()) recordFailure(error);
    }));
    return recording.get(page);
}

/**
 * Saves what `page` has run and starts over. V8 drops a document's counts with
 * the document, even with `resetOnNavigation: false`.
 */
async function saveAndRestart(page: Page) {
    const captured = sources.get(page);
    try {
        await save(page);
    } catch (error) {
        recordFailure(error);
    }
    if (!captured || page.isClosed() || closing.has(page)) return;
    sources.set(page, captured);
    await start(page);
}

/** Navigations take turns, so none restarts a recording another is still stopping. */
function checkpoint(page: Page) {
    const next = (checkpoints.get(page) ?? Promise.resolve()).then(() => saveAndRestart(page));
    checkpoints.set(page, next);
    return next;
}

/** Saves `page` for closing, after any checkpoint in flight. */
async function finish(page: Page) {
    await checkpoints.get(page);
    closing.add(page);
    await save(page);
}

/** Records `page`'s coverage until it closes (or its context does). */
function track(page: Page) {
    if (recording.has(page)) return;
    // Chromium can lose Debugger.getScriptSource during navigation. Preserve
    // the actual response, not a later fetch that could serve a different build.
    const capturedSources = new Map<string, Promise<CapturedSource>>();
    sources.set(page, capturedSources);
    page.on('response', (response) => {
        const url = response.url();
        if (!url.includes('/_next/static/') || response.request().resourceType() !== 'script'
            || !response.ok() || savedSources.has(url)) return;
        const captured = response.text().then(
            (source): CapturedSource => ({ source }),
            (error: unknown): CapturedSource => ({ error }),
        );
        const previous = capturedSources.get(url);
        capturedSources.set(url, previous
            ? previous.then((result) => 'source' in result ? result : captured)
            : captured);
    });
    start(page);
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
        await checkpoint(page);
        return goto(url, options);
    };
    const reload = page.reload.bind(page);
    page.reload = async (options) => {
        await checkpoint(page);
        return reload(options);
    };
    const close = page.close.bind(page);
    page.close = async (options) => {
        try {
            await finish(page);
        } catch (error) {
            recordFailure(error);
        } finally {
            await close(options);
        }
    };
}

/** Records coverage for every page opened in `context`. A no-op unless collecting. */
export function trackContext<T extends BrowserContext>(context: T): T {
    if (!dir || context.browser()?.browserType().name() !== 'chromium') return context;
    if (trackedContexts.has(context)) return context;
    trackedContexts.add(context);
    context.pages().forEach(track);
    context.on('page', track);
    // A page the test opens is recording before the test can navigate it.
    // (Pages the app opens itself, like popups, start recording a moment late.)
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
        const page = await newPage();
        track(page);
        await recording.get(page);
        return page;
    };
    const close = context.close.bind(context);
    context.close = async (options) => {
        try {
            await Promise.all(context.pages().map((page) => finish(page).catch(recordFailure)));
        } finally {
            await close(options);
        }
    };
    return context;
}

/** Playwright's `test`, with every context made from the `browser` fixture tracked. */
export const test = base.extend({
    browser: [async ({ browser }, use) => {
        const newContext = browser.newContext.bind(browser);
        browser.newContext = async (options) => trackContext(await newContext(options));
        await use(browser);
    }, { scope: 'worker' }],
});

export { expect } from '@playwright/test';
