import { test } from "node:test";
import assert from "node:assert/strict";
import { haveSettingsChanged, type BrowserSettingsValues } from "./settingsChanges.ts";

const saved: BrowserSettingsValues = {
  timeout: 0,
  limit: 300,
  expansionLimit: 300,
  defaultQuery: "MATCH (n) RETURN n",
  runDefaultQuery: true,
  refreshInterval: 10,
  maxTabs: 10,
  graphsSortOrder: "a-z",
  maxSavedMessages: 5,
  captionsKeys: [["name", false], ["title", true]],
  showPropertyKeyPrefix: false,
  cypherOnly: false,
  columnWidth: 25,
  rowHeight: 40,
  rowHeightExpandMultiple: 3,
  maxItemsForSearch: 20,
  chatModelSource: "api-key",
  localLlmProvider: "ollama",
  localLlmEndpoint: "http://localhost:11434",
  model: "",
};

// One edit per setting. The type makes a new setting fail to compile until it is listed here.
const edits: { [K in keyof BrowserSettingsValues]: BrowserSettingsValues[K] } = {
  timeout: 5,
  limit: 0,
  expansionLimit: 0,
  defaultQuery: "",
  runDefaultQuery: false,
  refreshInterval: 30,
  maxTabs: 3,
  graphsSortOrder: "z-a",
  maxSavedMessages: 10,
  captionsKeys: [["name", false]],
  showPropertyKeyPrefix: true,
  cypherOnly: true,
  columnWidth: 50,
  rowHeight: 60,
  rowHeightExpandMultiple: 5,
  maxItemsForSearch: 50,
  chatModelSource: "local",
  localLlmProvider: "lmstudio",
  localLlmEndpoint: "http://localhost:1234",
  model: "gpt",
};

test("equal drafts are not a change, even as separate objects", () => {
  assert.equal(haveSettingsChanged(structuredClone(saved), saved), false);
});

for (const [name, value] of Object.entries(edits)) {
  test(`an edited ${name} is a change`, () => {
    assert.equal(haveSettingsChanged({ ...saved, [name]: value }, saved), true);
  });
}

test("caption keys compare by name, prefix flag and order", () => {
  for (const captionsKeys of [
    [["label", false], ["title", true]],
    [["name", true], ["title", true]],
    [["title", true], ["name", false]],
  ] as [string, boolean][][]) {
    assert.equal(haveSettingsChanged({ ...saved, captionsKeys }, saved), true);
  }
});
