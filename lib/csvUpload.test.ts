import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
    buildLoadCsvBodyStarter,
    buildLoadCsvPrefix,
    buildLoadCsvQuery,
    formatFileSize,
    isBlobDirectUploadTarget,
    isRecord,
    isS3DirectUploadTarget,
    uploadCsvToS3PresignedUrl,
} from "./csvUpload.ts";

describe("LOAD CSV query", () => {
    it("adds WITH HEADERS only when asked", () => {
        assert.equal(buildLoadCsvPrefix(true), "LOAD CSV WITH HEADERS FROM $csvUrl AS row");
        assert.equal(buildLoadCsvPrefix(false), "LOAD CSV FROM $csvUrl AS row");
    });

    it("puts the trimmed body after the prefix", () => {
        assert.equal(
            buildLoadCsvQuery(false, `\n${buildLoadCsvBodyStarter()}`),
            "LOAD CSV FROM $csvUrl AS row\nWITH row\nRETURN count(*) AS rows_loaded",
        );
    });

    it("is only the prefix for a blank body", () => {
        assert.equal(buildLoadCsvQuery(false, "  \n"), "LOAD CSV FROM $csvUrl AS row");
    });
});

describe("formatFileSize", () => {
    it("picks the unit by size", () => {
        assert.equal(formatFileSize(0), "0 bytes");
        assert.equal(formatFileSize(1), "1 byte");
        assert.equal(formatFileSize(1536), "1.5 KB");
        assert.equal(formatFileSize(5 * 1024 * 1024), "5.0 MB");
        assert.equal(formatFileSize(3 * 1024 * 1024 * 1024), "3.0 GB");
    });
});

const s3 = { type: "s3-presigned-put", method: "PUT", url: "https://s3.test/key", headers: { "Content-Type": "text/csv" } } as const;
const blob = { type: "blob-client-token", pathname: "a.csv", token: "t", access: "private", multipart: false, contentType: "text/csv" } as const;

describe("direct upload targets", () => {
    it("treats only plain objects as records", () => {
        assert.equal(isRecord({}), true);
        [null, undefined, "text", []].forEach((value) => assert.equal(isRecord(value), false));
    });

    it("accepts a complete target of its own kind only", () => {
        assert.equal(isS3DirectUploadTarget(s3), true);
        assert.equal(isBlobDirectUploadTarget(blob), true);
        assert.equal(isBlobDirectUploadTarget({ ...blob, access: "public" }), true);
        assert.equal(isS3DirectUploadTarget(blob), false);
        assert.equal(isBlobDirectUploadTarget(s3), false);
    });

    it("rejects missing or mistyped fields", () => {
        assert.equal(isS3DirectUploadTarget(null), false);
        assert.equal(isBlobDirectUploadTarget(null), false);
        [{ method: "POST" }, { url: 1 }, { headers: null }, { headers: { a: 1 } }]
            .forEach((change) => assert.equal(isS3DirectUploadTarget({ ...s3, ...change }), false));
        [{ pathname: 1 }, { token: 1 }, { access: "other" }, { multipart: "no" }, { contentType: 1 }]
            .forEach((change) => assert.equal(isBlobDirectUploadTarget({ ...blob, ...change }), false));
    });
});

describe("uploadCsvToS3PresignedUrl", () => {
    const originalXhr = globalThis.XMLHttpRequest;
    afterEach(() => { globalThis.XMLHttpRequest = originalXhr; });

    type Progress = { lengthComputable: boolean; loaded: number; total: number };
    class FakeXhr {
        static last: FakeXhr;
        status = 0;
        responseText = "";
        headers: Record<string, string> = {};
        request: string[] = [];
        sent: unknown;
        upload: { onprogress?: (event: Progress) => void } = {};
        onload?: () => void;
        onerror?: () => void;
        onabort?: () => void;
        constructor() { FakeXhr.last = this; }
        open(method: string, url: string) { this.request = [method, url]; }
        setRequestHeader(name: string, value: string) { this.headers[name] = value; }
        send(body: unknown) { this.sent = body; }
    }

    const start = () => {
        globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
        const progress: number[] = [];
        const file = new File(["a\n"], "a.csv");
        const done = uploadCsvToS3PresignedUrl(file, s3, (value) => progress.push(value));
        return { done, file, progress, xhr: FakeXhr.last };
    };

    it("sends the file with the signed headers and reports progress", async () => {
        const { done, file, progress, xhr } = start();
        xhr.upload.onprogress?.({ lengthComputable: false, loaded: 1, total: 2 });
        xhr.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 0 });
        xhr.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 });
        xhr.status = 204;
        xhr.onload?.();
        await done;
        assert.deepEqual(xhr.request, ["PUT", s3.url]);
        assert.deepEqual(xhr.headers, s3.headers);
        assert.equal(xhr.sent, file);
        assert.deepEqual(progress, [50, 100]);
    });

    it("reports the storage status and body", async () => {
        for (const [status, body, message] of [
            [403, " denied ", "S3 upload failed (403): denied."],
            [500, "", "S3 upload failed (500)."],
        ] as const) {
            const { done, xhr } = start();
            xhr.status = status;
            xhr.responseText = body;
            xhr.onload?.();
            await assert.rejects(done, { message });
        }
    });

    it("rejects on a network error and on abort", async () => {
        const failed = start();
        failed.xhr.onerror?.();
        await assert.rejects(failed.done, /network\/CORS\/TLS/);
        const aborted = start();
        aborted.xhr.onabort?.();
        await assert.rejects(aborted.done, { message: "S3 upload aborted." });
    });
});
