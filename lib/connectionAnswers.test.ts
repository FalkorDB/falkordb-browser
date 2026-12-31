import { test } from "node:test";
import assert from "node:assert/strict";
import { createConnectionAnswers } from "./connectionAnswers.ts";

/** Answers for connection "a", with a `start` that must not be refused. */
function connected() {
  const answers = createConnectionAnswers();
  answers.connect("a");
  const start = (pinnedId: string | null = null) => {
    const request = answers.start(pinnedId);
    assert.ok(request);
    return request;
  };
  return { answers, start };
}

test("only a different or missing connection drops the earlier answers", () => {
  const answers = createConnectionAnswers();
  assert.equal(answers.connect("a"), true);
  assert.equal(answers.connect("a"), false);
  assert.equal(answers.connect("b"), true);
  assert.equal(answers.connect(null), true);
  assert.equal(answers.connect(null), true);
  assert.equal(answers.connect("b"), true);
});

test("a refresh of the same connection keeps the first answer until its own arrives", () => {
  const { answers, start } = connected();
  const first = start();
  answers.connect("a");
  const second = start();
  assert.equal(first.accept("role"), true);
  assert.equal(second.accept("role"), true);
});

test("a late older answer does not replace a newer one to the same question", () => {
  const { start } = connected();
  const older = start();
  const newer = start();
  assert.equal(newer.accept("role"), true);
  assert.equal(older.accept("role"), false);
  assert.equal(older.accept("type"), true);
  assert.equal(older.isCurrent(), true);
});

test("an answer from before a switch or a sign-out never shows", () => {
  for (const between of ["b", null]) {
    const { answers, start } = connected();
    const old = start();
    answers.connect(between);
    assert.equal(old.isCurrent(), false);
    assert.equal(old.accept("role"), false);
    answers.connect("a");
    assert.equal(old.isCurrent(), false);
    assert.equal(old.accept("role"), false);
    assert.equal(start().accept("role"), true);
  }
});

test("nothing is asked while a switch is running, and a refused switch keeps the answers", () => {
  const { answers, start } = connected();
  const asked = start("a");
  assert.equal(answers.start("b"), null);
  // Refused: requests go to "a" again, and what was asked before still counts.
  assert.equal(answers.connect("a"), false);
  assert.equal(asked.accept("role"), true);
  assert.equal(start("a").accept("role"), true);
});

test("disconnecting drops a pending answer, and connecting again asks anew", () => {
  const { answers, start } = connected();
  const pending = start();
  answers.connect(null);
  assert.equal(pending.isCurrent(), false);
  assert.equal(pending.accept("role"), false);
  assert.equal(answers.connect("a"), true);
  assert.equal(start().accept("role"), true);
  assert.equal(pending.accept("role"), false);
});
