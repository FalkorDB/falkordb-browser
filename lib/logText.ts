import { inspect } from "node:util";

/**
 * A caller-supplied value as one quoted line for the server log, so that a line
 * break or a terminal control code in it cannot forge or hide a log entry. Pass
 * errors through it too: their messages can repeat the value, such as a host name.
 */
export function quoteForLog(value: unknown): string {
  return JSON.stringify(typeof value === "string" ? value : inspect(value))
    // JSON.stringify leaves these line breaks and control characters as they are
    .replace(/[\u007f-\u009f\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
