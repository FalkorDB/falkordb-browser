/** Browser-side helpers for the LOAD CSV upload flow. */

const CSV_URL_PLACEHOLDER = "$csvUrl";

export function buildLoadCsvPrefix(withHeaders: boolean): string {
    const loadPrefix = withHeaders ? "LOAD CSV WITH HEADERS" : "LOAD CSV";
    return `${loadPrefix} FROM ${CSV_URL_PLACEHOLDER} AS row`;
}

export function buildLoadCsvBodyStarter(): string {
    return "WITH row\nRETURN count(*) AS rows_loaded\n";
}

export function buildLoadCsvQuery(withHeaders: boolean, body: string): string {
    const prefix = buildLoadCsvPrefix(withHeaders);
    const normalizedBody = body.trim();
    return normalizedBody ? `${prefix}\n${normalizedBody}` : prefix;
}

export function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes.toLocaleString()} ${bytes === 1 ? "byte" : "bytes"}`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

interface S3DirectUploadTarget {
    type: "s3-presigned-put";
    method: "PUT";
    url: string;
    headers: Record<string, string>;
}

interface BlobDirectUploadTarget {
    type: "blob-client-token";
    pathname: string;
    token: string;
    access: "public" | "private";
    multipart: boolean;
    contentType: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isS3DirectUploadTarget(value: unknown): value is S3DirectUploadTarget {
    if (!isRecord(value)) return false;
    return value.type === "s3-presigned-put"
        && value.method === "PUT"
        && typeof value.url === "string"
        && isRecord(value.headers)
        && Object.values(value.headers).every((headerValue) => typeof headerValue === "string");
}

export function isBlobDirectUploadTarget(value: unknown): value is BlobDirectUploadTarget {
    if (!isRecord(value)) return false;
    return value.type === "blob-client-token"
        && typeof value.pathname === "string"
        && typeof value.token === "string"
        && (value.access === "public" || value.access === "private")
        && typeof value.multipart === "boolean"
        && typeof value.contentType === "string";
}

export async function uploadCsvToS3PresignedUrl(
    file: File,
    target: S3DirectUploadTarget,
    setUploadPct: (value: number) => void
): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(target.method, target.url, true);
        Object.entries(target.headers).forEach(([name, value]) => {
            xhr.setRequestHeader(name, value);
        });

        xhr.upload.onprogress = (event) => {
            if (!event.lengthComputable || event.total <= 0) return;
            setUploadPct(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        };

        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                setUploadPct(100);
                resolve();
                return;
            }
            const details = xhr.responseText?.trim();
            reject(new Error(`S3 upload failed (${xhr.status})${details ? `: ${details}` : ""}.`));
        };

        xhr.onerror = () => reject(new Error("S3 upload failed: network/CORS/TLS error while calling the presigned URL."));
        xhr.onabort = () => reject(new Error("S3 upload aborted."));
        xhr.send(file);
    });
}
