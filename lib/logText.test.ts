import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { quoteForLog } from "./logText.ts";

describe("quoteForLog", () => {
  it("quotes a plain value", () => {
    assert.equal(quoteForLog("bob"), '"bob"');
  });

  it("keeps line breaks and control codes visible on one line", () => {
    assert.equal(quoteForLog("a\r\nb\u001b[2K\u007f\u009b\u2028\u2029"), String.raw`"a\r\nb\u001b[2K\u007f\u009b\u2028\u2029"`);
  });

  it("puts an error on one line, with its code", () => {
    const text = quoteForLog(Object.assign(new Error("getaddrinfo ENOTFOUND evil\nforged entry"), { code: "ENOTFOUND" }));
    assert.doesNotMatch(text, /\n/);
    assert.match(text, /evil\\nforged entry/);
    assert.match(text, /code: 'ENOTFOUND'/);
  });
});
