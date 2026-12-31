/* eslint-disable no-param-reassign */
/* eslint-disable no-await-in-loop */
import { expect } from "@playwright/test";
import { Locator, Page, type Request } from "playwright";
import { readFileSync } from "fs";
import crypto from "crypto";

/** Runs a test's cleanup in a `finally` without letting it replace the test's own failure:
 *  a thrown error and an unsuccessful result are both reported as soft failures. */
export async function softCleanup(label: string, cleanup: () => Promise<boolean>): Promise<void> {
  const outcome = await cleanup().then(
    ok => ({ ok, error: "" }),
    (error: unknown) => ({ ok: false, error: `: ${error instanceof Error ? error.message : String(error)}` }),
  );
  expect.soft(outcome.ok, `${label}${outcome.error}`).toBe(true);
}

const adminAuthFile = "playwright/.auth/admin.json";

export function getQueryRequestParam(request: Request, name: "query" | "timeout"): string | null {
  if (request.method() !== "POST" || !request.postData()) {
    return new URL(request.url()).searchParams.get(name);
  }
  let body: unknown;
  try {
    body = request.postDataJSON();
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || !(name in body)) return null;
  const value = body[name as keyof typeof body];
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(`Unexpected query request parameter: ${name}`);
  }
  return String(value);
}

export const DEFAULT_CREATE_QUERY =
  "UNWIND range(1, 10) as x CREATE (n:n)-[e:e]->(m:m) RETURN *";
export const CREATE_TWO_NODES_QUERY =
  'CREATE (a:person1 {name: "a"}), (b:person2 {name: "b"}) RETURN *';
export const CREATE_NODE_QUERY = 'CREATE (a:person1 {name: "a"}) RETURN *';
export const CREATE_QUERY =
  'CREATE (a:person1 {name: "a"})-[c:KNOWS {name: "knows"}]->(b:person2) RETURN *';
export const CREATE_PERSON_RELATIONSHIP =
  'CREATE (a:person1 {name: "a", age: 30, gender: "male", occupation: "engineer"})-[c:KNOWS {name: "knows", since: 2020, strength: "strong"}]->(b:person2 {name: "b", age: 28, gender: "female", occupation: "designer"}) RETURN *';


/**
 * Normalize URL by removing trailing slash for comparison
 * @param url - The URL to normalize
 * @returns URL without trailing slash
 */
export function normalizeUrl(url: string | null | undefined): string {
  return url?.replace(/\/$/, '') || '';
}

/**
 * Origin + pathname of a URL, discarding the query string and hash. Use this
 * when asserting that navigation landed on a given page (e.g. `/graph`): the app
 * legitimately appends a `?tab=<id>` param once a tab is active, so an exact
 * full-URL match is order-dependent and flaky.
 */
export function urlPath(url: string | null | undefined): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/$/, '');
  } catch {
    return normalizeUrl(url);
  }
}

/**
 * Initialize localStorage with default values required by the application.
 * Global user preferences use plain keys. Per-connection data (e.g. query history)
 * is prefixed with host:port: to match the runtime connection-scoped storage.
 */
export const initializeLocalStorage = (host = "localhost", port = 6379, username = "default", seedTimeout = true) => {
    const prefix = `${host}:${port}:${username}:`;
    return `
        ${seedTimeout ? 'if (!localStorage.getItem("timeout")) localStorage.setItem("timeout", "0");' : ""}
        if (!localStorage.getItem("limit")) localStorage.setItem("limit", "300");
        if (!localStorage.getItem("defaultQuery")) localStorage.setItem("defaultQuery", "");
        if (!localStorage.getItem("runDefaultQuery")) localStorage.setItem("runDefaultQuery", "false");
        if (!localStorage.getItem("${prefix}query history")) localStorage.setItem("${prefix}query history", "[]");
        if (!localStorage.getItem("refreshInterval")) localStorage.setItem("refreshInterval", "60");
        if (!localStorage.getItem("tutorial")) localStorage.setItem("tutorial", "false");
        // A release far in the future counts as seen, so the What's New popup never covers a test.
        if (!localStorage.getItem("whatsNewSeen")) localStorage.setItem("whatsNewSeen", "v999.0.0");
    `;
};

/**
 * Waits until the app has moved a seeded plain `secretKey` into the encrypted,
 * connection-scoped `<host>:<port>:<user>:chatApiKeys` entry. The migration takes
 * server round-trips after load, and until it lands the AI features report
 * "No API Key Provided". Storage alone does not prove the key is usable: once the
 * connection settles, the app drops the key from memory and decrypts it again, so
 * wait for those startup requests to finish first.
 */
export async function waitForChatKeyMigration(page: Page, timeout = 15000): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout });
  await page.waitForFunction(() => {
    if (localStorage.getItem("secretKey") !== null) return false;
    for (let i = 0; i < localStorage.length; i += 1) {
      if (localStorage.key(i)?.endsWith(":chatApiKeys")) return true;
    }
    return false;
  }, undefined, { timeout });
}

/**
 * Init script that mimics canvas fingerprinting protection (Brave Shields,
 * Firefox's resistFingerprinting): single-pixel `getImageData` reads come back
 * with their low bits flipped, deterministically per pixel. force-graph finds
 * the element under the pointer by reading one pixel from a hidden canvas, so
 * this is what made random nodes unclickable in #1084.
 */
export const simulateCanvasFingerprintNoise = () => `
    (() => {
        const read = CanvasRenderingContext2D.prototype.getImageData;
        CanvasRenderingContext2D.prototype.getImageData = function (...args) {
            const image = read.apply(this, args);
            const x = Math.floor(args[0]);
            const y = Math.floor(args[1]);
            if (args[2] === 1 && args[3] === 1 && (x * 31 + y * 17) % 3 !== 0) image.data[(x + y) % 3] ^= 1;
            return image;
        };
    })();
`;

export function delay(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export const waitForElementToBeVisible = async (
  locator: Locator,
  time = 500,
  retry = 10
): Promise<boolean> => {
  for (let i = 0; i < retry; i += 1) {
    try {
      if (await locator.isVisible()) {
        return true;
      }
    } catch (error) {
      console.error(`Error checking element visibility: ${error}`);
    }
    await delay(time);
  }
  return false;
};

export const waitForElementToNotBeVisible = async (
  locator: Locator,
  time = 500,
  retry = 10
): Promise<boolean> => {
  for (let i = 0; i < retry; i += 1) {
    try {
      if (!(await locator.isVisible())) {
        return true;
      }
    } catch (error) {
      console.error(`Error checking element visibility: ${error}`);
    }
    await delay(time);
  }
  return false;
};

export const waitForElementToBeEnabled = async (
  locator: Locator,
  time = 500,
  retry = 10
): Promise<boolean> => {
  for (let i = 0; i < retry; i += 1) {
    try {
      if (await locator.isEnabled()) {
        return true;
      }
    } catch (error) {
      console.error(`Error checking element enabled: ${error}`);
    }
    await delay(time);
  }
  return false;
};

export const waitForElementCount = async (
  locator: Locator,
  time = 500,
  retry = 10
): Promise<number> => {
  for (let i = 0; i < retry; i += 1) {
    try {
      const count = await locator.count();
      if (count > 0) {
        return count;
      }
    } catch (error) {
      console.error(`Error checking element count: ${error}`);
    }
    await delay(time);
  }
  return 0;
};

export const waitForTimeOut = async (page: Page, time = 500) => {
  await page.waitForTimeout(time);
};

export async function waitForURL(
  page: Page,
  expectedURL: string,
  timeout: number = 30000,
  interval: number = 1000
): Promise<void> {
  let elapsed = 0;

  while (elapsed < timeout) {
    const currentURL = page.url();
    const currentPath = new URL(currentURL).origin + new URL(currentURL).pathname;
    const expectedPath = new URL(expectedURL).origin + new URL(expectedURL).pathname;
    if (currentPath === expectedPath) {
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, interval);
    });
    elapsed += interval;
  }

  throw new Error(
    `Timed out waiting for URL to be ${expectedURL}. Current URL is ${page.url()}`
  );
}

export function findNodeByName(
  nodes: { name: string }[],
  nodeName: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any {
  return nodes.find((node) => node.name === nodeName);
}

export async function getAdminToken(): Promise<
  Record<string, string> | undefined
> {
  try {
    const authState = JSON.parse(readFileSync(adminAuthFile, "utf-8"));

    if (!authState?.cookies || !Array.isArray(authState.cookies)) {
      console.error("Invalid auth state: No cookies found.");
      return undefined;
    }

    const requiredCookies = [
      "authjs.callback-url",
      "authjs.csrf-token",
      "authjs.session-token",
    ];
    const cookieString = authState.cookies
      .filter((cookie: { name: string }) =>
        requiredCookies.includes(cookie.name)
      )
      .map(
        (cookie: { name: string; value: string }) =>
          `${cookie.name}=${cookie.value}`
      )
      .join("; ");

    if (!cookieString) {
      console.error("Required auth cookies not found.");
      return undefined;
    }

    return {
      Cookie: cookieString,
    };
  } catch (error) {
    console.error("Failed to retrieve admin cookies:", error);
    return undefined;
  }
}

export function getRandomString(prefix = "", delimiter = "_"): string {
  const uuid = crypto.randomUUID();
  const timestamp = Date.now();
  return `${prefix}${prefix ? delimiter : ""}${uuid}-${timestamp}`;
}

export async function interactWhenVisible<T>(
  element: Locator,
  action: (el: Locator) => Promise<T>,
  name: string,
  time?: number,
  retry?: number
): Promise<T> {
  const isVisible = await waitForElementToBeVisible(element, time, retry);
  if (!isVisible) throw new Error(`${name} is not visible!`);
  return action(element);
}

export async function pollForElementContent(
  element: Locator,
  elementName: string,
  loader?: Locator,
  maxRetries: number = 10,
  retryDelay: number = 500
): Promise<string | null> {
  if (loader) {
    await waitForElementToNotBeVisible(loader);
  }
  
  const isVisible = await waitForElementToBeVisible(element);
  
  if (!isVisible) {
    throw new Error(`${elementName} element is not visible`);
  }

  for (let i = 0; i < maxRetries; i += 1) {
    try {
      const content = await element.textContent();
      if (content !== null && content.trim() !== "") {
        return content;
      }
    } catch (error) {
      console.error(`Error getting ${elementName} on attempt ${i + 1}:`, error);
    }

    if (i < maxRetries - 1) {
      await delay(retryDelay);
    }
  }

  console.warn(
    `Failed to get ${elementName} after all retries, returning null`
  );
  return null;
}
