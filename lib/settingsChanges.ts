import type { ChatModelSource, LocalLlmProvider } from "../app/components/provider.ts";
import type { GraphSortOrder } from "./graphSortOrder.ts";

/** The browser settings that are edited as drafts and saved together. */
export interface BrowserSettingsValues {
  timeout: number;
  limit: number;
  expansionLimit: number;
  defaultQuery: string;
  runDefaultQuery: boolean;
  refreshInterval: number;
  maxTabs: number;
  graphsSortOrder: GraphSortOrder;
  maxSavedMessages: number;
  captionsKeys: [string, boolean][];
  showPropertyKeyPrefix: boolean;
  cypherOnly: boolean;
  columnWidth: number;
  rowHeight: number;
  rowHeightExpandMultiple: number;
  maxItemsForSearch: number;
  chatModelSource: ChatModelSource;
  localLlmProvider: LocalLlmProvider;
  localLlmEndpoint: string;
  model: string;
}

const areCaptionKeysEqual = (left: [string, boolean][], right: [string, boolean][]) =>
  left.length === right.length && left.every((key, index) => key[0] === right[index][0] && key[1] === right[index][1]);

/** Whether any draft differs from its saved setting. */
export function haveSettingsChanged(drafts: BrowserSettingsValues, saved: BrowserSettingsValues): boolean {
  const { captionsKeys: draftCaptionsKeys, ...draftValues } = drafts;
  const { captionsKeys, ...savedValues } = saved;
  return !areCaptionKeysEqual(draftCaptionsKeys, captionsKeys)
    || (Object.keys(savedValues) as (keyof typeof savedValues)[]).some((key) => draftValues[key] !== savedValues[key]);
}
