import TableView from "./tableView";

interface PickerResult {
    options: {
        suggestedName: string;
        types: { description: string; accept: Record<string, string[]> }[];
    };
    content: string;
    mimeType: string;
    closed: boolean;
}

export default class TableSavePicker extends TableView {
    async installSavePicker(outcome: "save" | "error"): Promise<void> {
        await this.page.addInitScript((selectedOutcome) => {
            Object.defineProperty(window, "showSaveFilePicker", {
                configurable: true,
                value: async (options: PickerResult["options"]) => {
                    if (selectedOutcome === "error") throw new Error("Save picker unavailable");
                    const result: PickerResult = { options, content: "", mimeType: "", closed: false };
                    return {
                        createWritable: async () => ({
                            write: async (blob: Blob) => {
                                result.content = await blob.text();
                                result.mimeType = blob.type;
                            },
                            close: async () => {
                                result.closed = true;
                                document.documentElement.dataset.savedTable = JSON.stringify(result);
                            },
                        }),
                    };
                },
            });
        }, outcome);
    }

    async getSavedTable(): Promise<PickerResult | null> {
        return this.page.evaluate(() => {
            const result = document.documentElement.dataset.savedTable;
            return result ? JSON.parse(result) as PickerResult : null;
        });
    }
}
