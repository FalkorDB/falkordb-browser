import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/use-toast";
import { type FormEvent, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { FileSpreadsheet, X } from "lucide-react";
import { Monaco } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import { put as putBlob } from "@vercel/blob/client";
import Dropzone from "../ui/Dropzone";
import Button from "../ui/Button";
import CloseDialog from "../CloseDialog";
import { BrowserSettingsContext, ConnectionContext, CypherLanguageContext, ForceGraphContext, GraphContext, HistoryQueryContext, IndicatorContext, TableViewContext, UDFContext } from "../provider";
import DialogComponent from "../DialogComponent";
import { cn, Data, getConnectionEpoch, getMemoryUsage, getMetaStats, MemoryValue, prepareArg, securedFetch, toUserFriendlyMessage, uploadFileWithProgress } from "@/lib/utils";
import { Progress } from "@/components/ui/progress";
import type { FileRejection } from "react-dropzone";
import EditorComponent, { LanguageConfig } from "../EditorComponent";
import { CYPHER_LANGUAGE_CONFIGURATION, CYPHER_LANGUAGE_NAME, DEFAULT_MONARCH_TOKENIZER, STATIC_SUGGESTIONS } from "../CypherEditor";
import { buildCypherCompletionItems, buildUdfFunctionSuggestions } from "../cypherLanguageSuggestions";
import { Graph, GraphInfo } from "../../api/graph/model";
import { CSV_UPLOAD_ENABLED } from "@/lib/graphUpload";

type UploadMode = "cypher" | "load-csv";

const ACCEPTED_CYPHER = {
    "text/plain": [".txt", ".cypher"],
    "application/octet-stream": [".txt", ".cypher"],
};

const ACCEPTED_CSV = {
    "text/csv": [".csv"],
    "application/vnd.ms-excel": [".csv"],
    "text/plain": [".csv"],
};

const PREVIEW_MAX_CHARS = 250_000;

const CSV_URL_PLACEHOLDER = "$csvUrl";

function buildLoadCsvPrefix(withHeaders: boolean): string {
    const loadPrefix = withHeaders ? "LOAD CSV WITH HEADERS" : "LOAD CSV";
    return `${loadPrefix} FROM ${CSV_URL_PLACEHOLDER} AS row`;
}

function buildLoadCsvBodyStarter(): string {
    return "WITH row\nRETURN count(*) AS rows_loaded\n";
}

function buildLoadCsvQuery(withHeaders: boolean, body: string): string {
    const prefix = buildLoadCsvPrefix(withHeaders);
    const normalizedBody = body.trim();
    return normalizedBody ? `${prefix}\n${normalizedBody}` : prefix;
}

function formatFileSize(bytes: number): string {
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

type CsvDirectUploadTarget = S3DirectUploadTarget | BlobDirectUploadTarget;

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isS3DirectUploadTarget(value: unknown): value is S3DirectUploadTarget {
    if (!isRecord(value)) return false;
    return value.type === "s3-presigned-put"
        && value.method === "PUT"
        && typeof value.url === "string"
        && isRecord(value.headers)
        && Object.values(value.headers).every((headerValue) => typeof headerValue === "string");
}

function isBlobDirectUploadTarget(value: unknown): value is BlobDirectUploadTarget {
    if (!isRecord(value)) return false;
    return value.type === "blob-client-token"
        && typeof value.pathname === "string"
        && typeof value.token === "string"
        && (value.access === "public" || value.access === "private")
        && typeof value.multipart === "boolean"
        && typeof value.contentType === "string";
}

/**
 * Pins a CSV request to this tab's connection. The file belongs to the connection's database
 * user, and without the header the server uses the connection that was selected last.
 */
const connectionHeaders = (connectionId: string | null): Record<string, string> =>
    connectionId ? { "X-Connection-Id": connectionId } : {};

async function uploadCsvToS3PresignedUrl(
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

export default function UploadGraph({ graphName, disabled, open, onOpenChange, onSuccess, mode: controlledMode, onModeChange }: {
    graphName: string
    disabled?: boolean
    open?: boolean
    onOpenChange?: (open: boolean) => void
    onSuccess?: () => void
    /** Optional controlled tab, so a caller can deep-link into "Load CSV". */
    mode?: UploadMode
    onModeChange?: (mode: UploadMode) => void
}) {
    // ── shared ──────────────────────────────────────────────────────────────
    const [internalMode, setInternalMode] = useState<UploadMode>("cypher");
    const mode = controlledMode ?? internalMode;
    const setMode = useCallback((next: UploadMode) => {
        setInternalMode(next);
        onModeChange?.(next);
    }, [onModeChange]);
    const [isLoading, setIsLoading] = useState(false);
    const [phase, setPhase] = useState<"uploading" | "processing" | null>(null);
    const [uploadPct, setUploadPct] = useState(0);
    const isControlled = typeof open === "boolean" && typeof onOpenChange === "function";
    const [internalOpen, setInternalOpen] = useState(false);
    const { toast } = useToast();
    const { settings: { userExperienceSettings: { captionKeysSettings: { showPropertyKeyPrefix } }, graphInfo: { showMemoryUsage } }, tutorialOpen } = useContext(BrowserSettingsContext);
    const { isReadOnly, activeConnectionId } = useContext(ConnectionContext);
    const { setData, setViewport, setGraphData } = useContext(ForceGraphContext);
    const { setSearch, setScrollPosition } = useContext(TableViewContext);
    const { graph, setGraph, setGraphInfo, fetchCount, setCurrentTab } = useContext(GraphContext);
    const { setHistoryQuery } = useContext(HistoryQueryContext);
    const { udfList } = useContext(UDFContext);
    const { cypherLanguageConfig } = useContext(CypherLanguageContext);
    const { indicator, setIndicator } = useContext(IndicatorContext);

    // ── cypher batch ─────────────────────────────────────────────────────────
    const [cypherFiles, setCypherFiles] = useState<File[]>([]);
    const pendingCypherUploadRef = useRef<{ file: File; id: string; graphName: string; connectionId: string | null } | null>(null);

    // ── load-csv ─────────────────────────────────────────────────────────────
    const [csvFiles, setCsvFiles] = useState<File[]>([]);
    /** Non-null once the CSV has been uploaded and a storage key is available. */
    const [csvKey, setCsvKey] = useState<string | null>(null);
    const [csvFileName, setCsvFileName] = useState("");
    const [csvQuery, setCsvQuery] = useState("");
    const [csvWithHeaders, setCsvWithHeaders] = useState(true);
    const [cypherPreviewOpen, setCypherPreviewOpen] = useState(false);
    const [cypherPreviewContent, setCypherPreviewContent] = useState("");
    const [csvPreviewOpen, setCsvPreviewOpen] = useState(false);
    const [csvPreviewContent, setCsvPreviewContent] = useState("");
    const [previewLoadingMode, setPreviewLoadingMode] = useState<UploadMode | null>(null);
    const cypherFormRef = useRef<HTMLFormElement>(null);
    const uploadCsvFormRef = useRef<HTMLFormElement>(null);
    const loadCsvFormRef = useRef<HTMLFormElement>(null);
    const discardPendingCypherAfterRequestRef = useRef(false);
    // Synchronous re-entrancy guard shared by all three ingestion handlers.
    // `isLoading` is async React state, but Monaco's Enter keybinding calls
    // requestSubmit() directly, so two submits can race before it renders —
    // guarding here prevents executing a Cypher batch / LOAD CSV twice.
    const inFlightRef = useRef(false);
    // Set only while a Cypher request may be using the staged file; a CSV request never does.
    const cypherInFlightRef = useRef(false);

    const udfSuggestions = useMemo(() => buildUdfFunctionSuggestions(udfList), [udfList]);

    const loadCsvLanguageConfig = useMemo((): LanguageConfig => ({
        monarchTokensProvider: DEFAULT_MONARCH_TOKENIZER,
        languageConfiguration: CYPHER_LANGUAGE_CONFIGURATION,
        triggerCharacters: ["."],
        getSuggestions: async (monacoInstance: Monaco, context, model) => {
            return buildCypherCompletionItems({
                monacoInstance,
                context,
                graphInfo: graph.GraphInfo,
                queryText: model?.getValue() ?? "",
                udfSuggestions,
                staticSuggestions: STATIC_SUGGESTIONS,
                includeGraphMetadata: true,
            });
        },
    }), [graph, udfSuggestions]);

    const editorLanguageConfig = useMemo((): LanguageConfig => {
        if (!cypherLanguageConfig) return loadCsvLanguageConfig;

        // Keep tokenizer ownership in the main Cypher editor so all Cypher
        // editors share the same highlighting state.
        const { monarchTokensProvider: _ignored, ...rest } = cypherLanguageConfig;
        return rest;
    }, [cypherLanguageConfig, loadCsvLanguageConfig]);

    const loadCsvPrefix = useMemo(
        () => (csvKey ? buildLoadCsvPrefix(csvWithHeaders) : ""),
        [csvKey, csvWithHeaders]
    );

    const fullCsvQuery = useMemo(
        () => (csvKey ? buildLoadCsvQuery(csvWithHeaders, csvQuery) : ""),
        [csvKey, csvWithHeaders, csvQuery]
    );

    // ─────────────────────────────────────────────────────────────────────────

    const dialogOpen = useMemo(
        () => (isControlled ? (open as boolean) : internalOpen),
        [isControlled, open, internalOpen]
    );

    const discardPendingCypherUpload = useCallback(() => {
        if (cypherInFlightRef.current) {
            discardPendingCypherAfterRequestRef.current = true;
            return;
        }
        const pending = pendingCypherUploadRef.current;
        if (!pending) return;
        pendingCypherUploadRef.current = null;
        void fetch(`/api/upload/${encodeURIComponent(pending.id)}`, {
            method: "DELETE",
            credentials: "same-origin",
            headers: connectionHeaders(pending.connectionId),
            keepalive: true,
        }).then((response) => {
            if (!response.ok && response.status !== 404) {
                console.error("Could not remove abandoned Cypher upload:", response.status);
            }
        }).catch((error: unknown) => {
            console.error("Could not remove abandoned Cypher upload:", error);
        });
    }, []);

    useEffect(() => {
        // Closing or reloading the tab does not unmount the component.
        const handlePageHide = (event: PageTransitionEvent) => {
            if (!event.persisted) discardPendingCypherUpload();
        };
        window.addEventListener("pagehide", handlePageHide);
        return () => {
            window.removeEventListener("pagehide", handlePageHide);
            discardPendingCypherUpload();
        };
    }, [discardPendingCypherUpload]);

    const handleCypherFileDrop = (files: File[]) => {
        const pending = pendingCypherUploadRef.current;
        if (pending && (files.length !== 1 || files[0] !== pending.file)) discardPendingCypherUpload();
        setCypherFiles(files);
    };

    const cleanupUploadedCsv = useCallback((key: string) => {
        // Best-effort cleanup for cancel/exit paths. Leading slash so the request
        // targets /api/... regardless of the current route (e.g. /graph).
        void fetch(`/api/csv-temp/${encodeURIComponent(key)}`, {
            method: "DELETE",
            credentials: "same-origin",
            headers: connectionHeaders(activeConnectionId),
        }).catch(() => undefined);
    }, [activeConnectionId]);

    const openFilePreview = useCallback(async (
        file: File,
        uploadMode: UploadMode,
        options?: { openDialog?: boolean; showTruncatedToast?: boolean }
    ) => {
        try {
            setPreviewLoadingMode(uploadMode);
            const shouldOpenDialog = options?.openDialog ?? true;
            const showTruncatedToast = options?.showTruncatedToast ?? true;

            const previewBlob = file.slice(0, PREVIEW_MAX_CHARS);
            let fileText = await previewBlob.text();
            const wasTruncated = file.size > PREVIEW_MAX_CHARS || fileText.length > PREVIEW_MAX_CHARS;
            if (fileText.length > PREVIEW_MAX_CHARS) {
                fileText = fileText.slice(0, PREVIEW_MAX_CHARS);
            }

            if (uploadMode === "cypher") {
                setCypherPreviewContent(fileText);
                if (shouldOpenDialog) setCypherPreviewOpen(true);
            } else {
                setCsvPreviewContent(fileText);
                if (shouldOpenDialog) setCsvPreviewOpen(true);
            }

            if (wasTruncated && showTruncatedToast) {
                toast({
                    title: "Preview truncated",
                    description: `Showing the first ${PREVIEW_MAX_CHARS.toLocaleString()} characters.`,
                });
            }
        } catch {
            toast({
                title: "Preview unavailable",
                description: "Could not read this file for preview.",
                variant: "destructive",
            });
        } finally {
            setPreviewLoadingMode(null);
        }
    }, [toast]);

    useEffect(() => {
        if (!cypherPreviewOpen || cypherFiles.length !== 1) return;
        void openFilePreview(cypherFiles[0], "cypher", { openDialog: false, showTruncatedToast: false });
    }, [cypherFiles, cypherPreviewOpen, openFilePreview]);

    useEffect(() => {
        if (!csvPreviewOpen || csvFiles.length !== 1) return;
        void openFilePreview(csvFiles[0], "load-csv", { openDialog: false, showTruncatedToast: false });
    }, [csvFiles, csvPreviewOpen, openFilePreview]);

    const isLoadCsvStepOne = mode === "load-csv" && !csvKey;
    const isLoadCsvStepTwo = mode === "load-csv" && Boolean(csvKey);
    const loadCsvStep = csvKey ? 2 : 1;

    const primaryAction = useMemo(() => {
        if (mode === "cypher") {
            return {
                label: "Upload",
                title: "Execute Cypher statements into the graph",
                testId: "uploadGraphConfirm",
                disabled: cypherFiles.length !== 1 || isLoading,
            };
        }

        if (isLoadCsvStepOne) {
            return {
                label: "Upload CSV",
                title: "Upload the CSV to temporary storage and get a temporary key",
                testId: "uploadCsvTempConfirm",
                disabled: csvFiles.length !== 1 || isLoading,
            };
        }

        return {
            label: "Run",
            title: "Execute the LOAD CSV query and import data into the graph",
            testId: "loadCsvRunConfirm",
            disabled: !graphName || !csvQuery.trim() || isLoading,
        };
    }, [mode, isLoadCsvStepOne, cypherFiles.length, isLoading, csvFiles.length, graphName, csvQuery]);

    const submitActiveForm = useCallback(() => {
        if (mode === "cypher") {
            cypherFormRef.current?.requestSubmit();
            return;
        }

        if (isLoadCsvStepOne) {
            uploadCsvFormRef.current?.requestSubmit();
            return;
        }

        if (isLoadCsvStepTwo) {
            loadCsvFormRef.current?.requestSubmit();
        }
    }, [mode, isLoadCsvStepOne, isLoadCsvStepTwo]);

    const footerViewAction = useMemo(() => {
        if (mode === "cypher") {
            return {
                uploadMode: "cypher" as const,
                file: cypherFiles[0],
                disabled: isLoading || cypherFiles.length !== 1,
                loading: previewLoadingMode === "cypher",
                title: "Preview selected Cypher file",
            };
        }

        if (isLoadCsvStepOne) {
            return {
                uploadMode: "load-csv" as const,
                file: csvFiles[0],
                disabled: isLoading || csvFiles.length !== 1,
                loading: previewLoadingMode === "load-csv",
                title: "Preview selected CSV file",
            };
        }

        return null;
    }, [csvFiles, cypherFiles, isLoadCsvStepOne, isLoading, mode, previewLoadingMode]);

    const handleOpenChange = (nextOpen: boolean, force = false) => {
        if (!nextOpen && (isLoading || inFlightRef.current) && !force) return;

        // If user closes/cancels after uploading a CSV (but before execution),
        // try deleting the temp file immediately as a best-effort cleanup.
        if (!nextOpen && !force && csvKey) {
            cleanupUploadedCsv(csvKey);
        }

        // Update internal state for every uncontrolled configuration (including a
        // callback-only consumer that passes onOpenChange but no `open`), and
        // always forward to onOpenChange when provided.
        if (!isControlled) {
            setInternalOpen(nextOpen);
        }
        onOpenChange?.(nextOpen);
    };

    useEffect(() => {
        if (!dialogOpen) {
            discardPendingCypherUpload();
            setCypherFiles([]);
            setCsvFiles([]);
            setCsvKey(null);
            setCsvFileName("");
            setCsvQuery("");
            setCsvWithHeaders(true);
            setCypherPreviewOpen(false);
            setCypherPreviewContent("");
            setCsvPreviewOpen(false);
            setCsvPreviewContent("");
            setPreviewLoadingMode(null);
            setIsLoading(false);
            setPhase(null);
            setUploadPct(0);
        }
    }, [dialogOpen, discardPendingCypherUpload]);

    const resetMode = useCallback(() => {
        if (csvKey) {
            cleanupUploadedCsv(csvKey);
        }
        setCsvKey(null);
        setCsvFileName("");
        setCsvQuery("");
        setCsvWithHeaders(true);
        setCypherPreviewOpen(false);
        setCypherPreviewContent("");
        setCsvPreviewOpen(false);
        setCsvPreviewContent("");
        setPreviewLoadingMode(null);
        setPhase(null);
        setUploadPct(0);
    }, [csvKey, cleanupUploadedCsv]);

    // ── cypher batch handlers ─────────────────────────────────────────────────

    const handleCypherDropRejected = (rejections: FileRejection[]) => {
        const tooMany = rejections.some((r) => r.errors.some((e) => e.code === "too-many-files"));
        toast({
            title: "Couldn't add file",
            description: tooMany ? "Please drop a single file." : "Please choose a .txt or .cypher file.",
            variant: "destructive",
        });
    };

    const onUploadCypher = async (e: FormEvent) => {
        e.preventDefault();

        if (!graphName) {
            toast({ title: "Error", description: "Select a single graph before uploading.", variant: "destructive" });
            return;
        }
        if (cypherFiles.length !== 1) {
            toast({ title: "Error", description: "Please select exactly one file.", variant: "destructive" });
            return;
        }
        if (inFlightRef.current) return;
        const cid = activeConnectionId;
        const pending = pendingCypherUploadRef.current;
        const matchingPending = pending?.file === cypherFiles[0]
            && pending.graphName === graphName
            && pending.connectionId === cid
            ? pending
            : null;
        if (pending && !matchingPending) discardPendingCypherUpload();
        let id = matchingPending?.id;
        let processingRequestPending = false;
        inFlightRef.current = true;
        cypherInFlightRef.current = true;

        try {
            setIsLoading(true);
            setPhase("uploading");
            setUploadPct(0);

            // Pin the graph mutation to the connection active when the upload began.
            const startEpoch = getConnectionEpoch();

            if (!id) {
                const uploadResult = await uploadFileWithProgress("api/upload", cypherFiles[0], toast, setIndicator, setUploadPct);
                if (!uploadResult.ok) return;

                try {
                    const parsed = JSON.parse(uploadResult.body) as { id?: string };
                    if (!parsed.id) throw new Error("Missing id in upload response");
                    id = parsed.id;
                } catch {
                    toast({ title: "Upload failed", description: "Unexpected response from server.", variant: "destructive" });
                    return;
                }
            }
            setPhase("processing");

            processingRequestPending = true;
            const processResult = await securedFetch(
                `api/graph/${prepareArg(graphName)}/upload`,
                { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fileId: id }) },
                toast,
                setIndicator,
                cid
            );
            // A proxy can answer 502 or 504 while the batch runs, so keep the staged file as for a lost response.
            if (processResult.status >= 500) throw new Error(`Cypher batch processing answered ${processResult.status}`);
            // The rate limiter answers before the batch runs, so a retry can reuse the staged file.
            if (processResult.status === 429) {
                pendingCypherUploadRef.current = { file: cypherFiles[0], id, graphName, connectionId: cid };
                return;
            }
            if (!processResult.ok) {
                if (processResult.status === 404) {
                    const errorBody: unknown = await processResult.json();
                    if (isRecord(errorBody) && errorBody.code === "STAGED_UPLOAD_MISSING") {
                        setCypherFiles([]);
                    }
                }
                processingRequestPending = false;
                pendingCypherUploadRef.current = null;
                return;
            }
            const data = await processResult.json() as { message?: string } | null;
            processingRequestPending = false;
            pendingCypherUploadRef.current = null;

            // Keep Graph Info in sync after a successful Cypher batch upload.
            // Only mutate panel state for the currently active graph.
            if (graph.Id === graphName) {
                try {
                    const readOnlyParam = isReadOnly ? '&readOnly=true' : '';
                    const metaStats = await getMetaStats(graphName, toast, setIndicator, isReadOnly, { connectionId: cid });
                    const propertyInfo = await securedFetch(
                        `api/graph/${prepareArg(graphName)}/info?type=${prepareArg("(property key)")}${readOnlyParam}`,
                        { method: "GET" },
                        toast,
                        setIndicator,
                        cid
                    );

                    const propertyJson = propertyInfo.ok
                        ? await propertyInfo.json() as { result?: { data?: Array<{ info?: unknown }> } }
                        : undefined;

                    const propertyKeys = (propertyJson?.result?.data ?? [])
                        .map((entry) => (typeof entry?.info === "string" ? entry.info : undefined))
                        .filter((value): value is string => typeof value === "string");

                    const memoryUsage = showMemoryUsage
                        ? await getMemoryUsage(graphName, toast, setIndicator, cid)
                        : new Map<string, MemoryValue>();

                    const nextGraphInfo = await GraphInfo.create(
                        propertyKeys,
                        metaStats?.[0] ?? [],
                        metaStats?.[1] ?? [],
                        memoryUsage,
                        toast,
                        setIndicator,
                        cid
                    );

                    if (getConnectionEpoch() === startEpoch) {
                        setGraphInfo(nextGraphInfo);
                        await fetchCount(graphName, { connectionId: cid, epoch: startEpoch });
                    }
                } catch {
                    // Keep upload success behavior even if post-refresh metadata fails.
                }
            }

            toast({ title: "Upload completed", description: data?.message || "Graph data uploaded successfully." });
            setCypherFiles([]);
            onSuccess?.();
            handleOpenChange(false, true);
        } catch {
            if (id && processingRequestPending) {
                pendingCypherUploadRef.current = { file: cypherFiles[0], id, graphName, connectionId: cid };
            }
            toast({
                title: "Upload state uncertain",
                description: "The request may have completed. Refresh and verify graph data before retrying.",
                variant: "destructive",
            });
        } finally {
            inFlightRef.current = false;
            cypherInFlightRef.current = false;
            if (discardPendingCypherAfterRequestRef.current) {
                discardPendingCypherAfterRequestRef.current = false;
                discardPendingCypherUpload();
            }
            setIsLoading(false);
            setPhase(null);
            setUploadPct(0);
        }
    };

    // ── load-csv handlers ─────────────────────────────────────────────────────

    const handleCsvDropRejected = (rejections: FileRejection[]) => {
        const tooMany = rejections.some((r) => r.errors.some((e) => e.code === "too-many-files"));
        toast({
            title: "Couldn't add file",
            description: tooMany ? "Please drop a single file." : "Please choose a .csv file.",
            variant: "destructive",
        });
    };

    const onUploadCsvToTemp = async (e: FormEvent) => {
        e.preventDefault();

        if (!graphName) {
            toast({ title: "Error", description: "Select a single graph before uploading.", variant: "destructive" });
            return;
        }
        if (csvFiles.length !== 1) {
            toast({ title: "Error", description: "Please select exactly one CSV file.", variant: "destructive" });
            return;
        }
        if (inFlightRef.current) return;
        inFlightRef.current = true;

        try {
            setIsLoading(true);
            setPhase("uploading");
            setUploadPct(0);

            const file = csvFiles[0];
            const fileName = file.name;

            // Cloud mode: request a direct upload target and send bytes straight
            // to storage (S3/Blob) without proxying through /api/csv-temp.
            const directInit = await fetch("/api/csv-temp/direct", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json", ...connectionHeaders(activeConnectionId) },
                body: JSON.stringify({
                    filename: file.name,
                    contentType: file.type || "text/csv",
                    sizeBytes: file.size,
                }),
            });

            let key: string | null = null;
            if (directInit.ok) {
                const parsedRaw = await directInit.json() as unknown;
                if (!isRecord(parsedRaw) || typeof parsedRaw.key !== "string") {
                    toast({ title: "Upload failed", description: "Unexpected direct-upload response.", variant: "destructive" });
                    return;
                }
                const uploadTarget = parsedRaw.upload;
                if (!isS3DirectUploadTarget(uploadTarget) && !isBlobDirectUploadTarget(uploadTarget)) {
                    toast({ title: "Upload failed", description: "Unexpected direct-upload response.", variant: "destructive" });
                    return;
                }

                if (uploadTarget.type === "s3-presigned-put") {
                    await uploadCsvToS3PresignedUrl(file, uploadTarget, setUploadPct);
                } else {
                    await putBlob(uploadTarget.pathname, file, {
                        access: uploadTarget.access,
                        token: uploadTarget.token,
                        contentType: uploadTarget.contentType,
                        multipart: uploadTarget.multipart,
                        onUploadProgress: (event) => {
                            setUploadPct(Math.min(100, Math.round(event.percentage)));
                        },
                    });
                    setUploadPct(100);
                }

                key = parsedRaw.key;
            } else {
                let directInitMessage = "Failed to prepare direct upload.";
                try {
                    const errorBody = (await directInit.json()) as { message?: string };
                    if (typeof errorBody?.message === "string" && errorBody.message.trim()) {
                        directInitMessage = errorBody.message;
                    }
                } catch {
                    // keep default message
                }

                // The proxied upload would refuse the file too, but only after sending most of it.
                if (directInit.status === 413) {
                    toast({ title: "Upload failed", description: directInitMessage, variant: "destructive" });
                    return;
                }

                // Fallback to proxied upload. This keeps local mode resilient when
                // /api/csv-temp/direct fails transiently (auth/CORS/network).
                const uploadResult = await uploadFileWithProgress("api/csv-temp", file, toast, setIndicator, setUploadPct);
                if (!uploadResult.ok) {
                    if (directInit.status !== 409) {
                        toast({ title: "Upload failed", description: directInitMessage, variant: "destructive" });
                    }
                    return;
                }
                try {
                    const parsed = JSON.parse(uploadResult.body) as { key?: string };
                    if (!parsed.key) throw new Error("Missing key in upload response");
                    key = parsed.key;
                } catch {
                    toast({ title: "Upload failed", description: "Unexpected response from server.", variant: "destructive" });
                    return;
                }
            }

            if (!key) {
                toast({ title: "Upload failed", description: "Failed to obtain upload key.", variant: "destructive" });
                return;
            }

            setCsvKey(key);
            setCsvFileName(fileName);
            setCsvQuery(buildLoadCsvBodyStarter());
            setCsvPreviewOpen(false);
        } catch (error) {
            const rawMessage = error instanceof Error ? error.message : "";
            const cspBlocked = /content security policy|csp|connect-src|blocked/i.test(rawMessage);
            toast({
                title: cspBlocked ? "Upload blocked by browser policy" : "Upload failed",
                description: cspBlocked
                    ? "Direct upload was blocked by Content-Security-Policy. Allow Blob/S3 host in connect-src (CSP_CONNECT_SRC) and retry."
                    : (rawMessage || "The request may have completed. Refresh and verify before retrying."),
                variant: "destructive",
            });
        } finally {
            inFlightRef.current = false;
            setIsLoading(false);
            setPhase(null);
            setUploadPct(0);
        }
    };

    const onRunLoadCsv = async (e: FormEvent) => {
        e.preventDefault();

        if (!graphName) {
            toast({ title: "Error", description: "Select a single graph before running LOAD CSV.", variant: "destructive" });
            return;
        }

        if (!csvKey || !csvQuery.trim()) return;
        if (inFlightRef.current) return;
        inFlightRef.current = true;

        // Pin the whole ingestion to the connection active when it started, so a
        // mid-flight switch can't run it against another DB or apply stale results.
        const cid = activeConnectionId;
        const startEpoch = getConnectionEpoch();

        try {
            setIsLoading(true);
            setPhase("processing");

            const result = await securedFetch(
                `api/graph/${prepareArg(graphName)}/load-csv`,
                { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: csvKey, withHeaders: csvWithHeaders, body: csvQuery }) },
                toast,
                setIndicator,
                cid
            );
            if (!result.ok) return;

            const data = await result.json() as {
                message?: string;
                error?: { message?: string; status?: number };
                result?: { data?: Data; headers?: string[] };
            };

            // The import streams a keep-alive heartbeat then a single JSON object;
            // a query-execution failure is reported in the body (HTTP 200) as
            // `error` rather than a status code. Route it through the same
            // user-friendly mapping securedFetch uses (syntax highlighting, hints,
            // allowlisted verbatim messages).
            if (data.error) {
                const friendly = toUserFriendlyMessage(
                    data.error.message ?? "Failed to execute the LOAD CSV query.",
                    data.error.status ?? 422,
                    { query: fullCsvQuery }
                );
                toast({
                    title: friendly.title,
                    description: friendly.description,
                    variant: "destructive",
                    rawMessage: friendly.rawMessage,
                    hint: friendly.hint,
                    hintLink: friendly.hintLink,
                });
                return;
            }

            if (Array.isArray(data.result?.data)) {
                let graphInfo: GraphInfo | undefined;
                try {
                    const readOnlyParam = isReadOnly ? '&readOnly=true' : '';
                    const metaStats = await getMetaStats(graphName, toast, setIndicator, isReadOnly, { connectionId: cid });
                    const propertyInfo = await securedFetch(
                        `api/graph/${prepareArg(graphName)}/info?type=${prepareArg("(property key)")}${readOnlyParam}`,
                        { method: "GET" },
                        toast,
                        setIndicator,
                        cid
                    );
                    const propertyJson = propertyInfo.ok
                        ? await propertyInfo.json() as { result?: { data?: Array<{ info?: unknown }> } }
                        : undefined;
                    const propertyKeys = (propertyJson?.result?.data ?? [])
                        .map((entry) => (typeof entry?.info === "string" ? entry.info : undefined))
                        .filter((value): value is string => typeof value === "string");
                    const memoryUsage = showMemoryUsage
                        ? await getMemoryUsage(graphName, toast, setIndicator, cid)
                        : new Map<string, MemoryValue>();

                    graphInfo = await GraphInfo.create(
                        propertyKeys,
                        metaStats?.[0] ?? [],
                        metaStats?.[1] ?? [],
                        memoryUsage,
                        toast,
                        setIndicator,
                        cid
                    );
                } catch {
                    graphInfo = graph.Id === graphName
                        ? graph.GraphInfo
                        : undefined;
                }

                const nextGraph = await Graph.create(
                    graphName,
                    { data: data.result.data, headers: data.result.headers },
                    showPropertyKeyPrefix,
                    graph.CurrentLimit,
                    graphInfo
                );

                if (getConnectionEpoch() !== startEpoch) return;

                setGraph(nextGraph);
                setGraphInfo(nextGraph.GraphInfo);
                setData({ ...nextGraph.Elements });
                setViewport(undefined);
                setGraphData(undefined);
                setSearch("");
                setScrollPosition(0);
                await fetchCount(graphName, { connectionId: cid, epoch: startEpoch });
                if (!tutorialOpen) {
                    setCurrentTab(nextGraph.getElements().length === 0 && nextGraph.Data.length !== 0 ? "Table" : "Graph");
                }
            }

            toast({ title: "LOAD CSV completed", description: data.message || "Data imported successfully." });

            // Reflect the executed LOAD CSV query in the main editor state
            // without appending anything to query history.
            setHistoryQuery((prev) => ({
                ...prev,
                counter: 0,
                query: fullCsvQuery,
                currentQuery: {
                    ...prev.currentQuery,
                    text: fullCsvQuery,
                    graphName,
                },
            }));

            onSuccess?.();
            handleOpenChange(false, true);
        } catch {
            toast({
                title: "Upload state uncertain",
                description: "The import may have completed. Refresh and verify graph data before retrying.",
                variant: "destructive",
            });
        } finally {
            inFlightRef.current = false;
            setIsLoading(false);
            setPhase(null);
        }
    };

    const handleLoadCsvEditorDidMount = useCallback((editor: monaco.editor.IStandaloneCodeEditor) => {
        editor.addAction({
            id: "upload-load-csv-submit",
            label: "Run LOAD CSV query",
            keybindings: [monaco.KeyCode.Enter],
            precondition: "!suggestWidgetVisible",
            run: () => {
                loadCsvFormRef.current?.requestSubmit();
            },
        });

        // An action, not a command: a command would also replace the shortcut in the main query editor.
        const newlineShortcut = editor.addAction({
            id: "upload-load-csv-newline",
            label: "Insert newline",
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
            run: () => { editor.trigger("keyboard", "type", { text: "\n" }); },
        });
        editor.onDidDispose(() => newlineShortcut.dispose());

        editor.addAction({
            id: "upload-load-csv-escape",
            label: "Blur upload editor",
            keybindings: [monaco.KeyCode.Escape],
            precondition: "!suggestWidgetVisible",
            run: () => {
                (document.activeElement as HTMLElement | null)?.blur();
            },
        });
    }, []);

    // ─────────────────────────────────────────────────────────────────────────

    const progressBar = phase && (
        <div className="relative" data-testid="uploadProgress">
            <Progress
                value={phase === "uploading" ? uploadPct : 100}
                className={cn("h-5", phase === "processing" ? "animate-pulse" : undefined)}
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-2">
                <span className="truncate text-[11px] font-medium text-foreground">
                    {phase === "uploading" ? `Uploading file… ${uploadPct}%` : "Processing…"}
                </span>
            </div>
        </div>
    );

    return (
        <DialogComponent
            open={dialogOpen}
            onOpenChange={handleOpenChange}
            trigger={
                !isControlled
                    ? <Button
                        className="p-1 text-xs"
                        variant="Primary"
                        label="Upload Data"
                        title="Upload data into the selected graph"
                        disabled={disabled}
                        data-testid="uploadGraph"
                    />
                    : <Button className="hidden" />
            }
            title="Upload Data"
            // A fixed height leaves a large void on a phone and pushes the footer off-screen
            // once a preview is open, so let the dialog hug its content there and rely on the
            // base `mobile:max-h-[90dvh] mobile:overflow-y-auto` cap instead.
            className="h-[min(86vh,680px)] w-[min(94vw,760px)] mobile:h-auto mobile:w-[94vw]"
        >
            <div className="h-full p-3 flex flex-col gap-3 overflow-hidden mobile:overflow-visible mobile:p-1">
                <Tabs
                    value={mode}
                    onValueChange={(v) => { setMode(v as UploadMode); resetMode(); }}
                    className="w-full h-full flex flex-col overflow-hidden mobile:overflow-visible"
                >
                    <TabsList className="h-fit shrink-0 bg-background gap-1">
                        <TabsTrigger
                            className={cn("px-2 py-0.5 text-sm border border-transparent hover:bg-background/10 hover:border-border/10 data-[state=active]:!bg-secondary data-[state=active]:!text-primary")}
                            value="cypher"
                            disabled={isLoading}
                        >
                            Cypher batch
                        </TabsTrigger>
                        {CSV_UPLOAD_ENABLED && (
                            <TabsTrigger
                                className={cn("px-2 py-0.5 text-sm border border-transparent hover:bg-background/10 hover:border-border/10 data-[state=active]:!bg-secondary data-[state=active]:!text-primary")}
                                value="load-csv"
                                disabled={isLoading}
                            >
                                Load CSV
                            </TabsTrigger>
                        )}
                    </TabsList>

                    {/* ── Cypher batch ─────────────────────────────────── */}
                    <TabsContent value="cypher" className="mt-2 flex-1 overflow-hidden mobile:overflow-visible">
                        <form ref={cypherFormRef} onSubmit={onUploadCypher} className="flex h-full flex-col gap-4">
                            <p className="text-sm text-muted-foreground">
                                Upload a .txt or .cypher file and execute each statement sequentially into the existing graph.
                            </p>
                            <Dropzone
                                filesCount
                                className="flex-col"
                                maxFiles={1}
                                disabled={isLoading}
                                onFileDrop={handleCypherFileDrop}
                                onDropRejected={handleCypherDropRejected}
                                accept={ACCEPTED_CYPHER}
                            />
                            {cypherFiles.length === 1 && (
                                <div className="rounded-lg border border-border bg-secondary/30 px-3 py-2">
                                    <div className="flex items-center gap-2">
                                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                                            <FileSpreadsheet size={16} />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate text-sm font-medium" title={cypherFiles[0].name}>
                                                {cypherFiles[0].name}
                                            </p>
                                            <p className="text-xs text-muted-foreground">
                                                {formatFileSize(cypherFiles[0].size)} · Cypher file ready to upload
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => handleCypherFileDrop([])}
                                            className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
                                            title="Remove file"
                                            aria-label="Remove selected Cypher file"
                                            disabled={isLoading}
                                        >
                                            <X size={14} />
                                        </button>
                                    </div>
                                </div>
                            )}
                            {cypherPreviewOpen && (
                                <div className="rounded-lg border border-border bg-muted/30 p-2">
                                    <div className="mb-2 flex items-center justify-between">
                                        <p className="text-xs font-medium text-muted-foreground">Read-only file preview</p>
                                        <button
                                            type="button"
                                            onClick={() => setCypherPreviewOpen(false)}
                                            className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-background/60 hover:text-foreground"
                                        >
                                            Hide preview
                                        </button>
                                    </div>
                                    <div className="h-44 mobile:h-32 w-full rounded-md border border-border overflow-hidden">
                                        <EditorComponent
                                            className="SofiaSans"
                                            language={CYPHER_LANGUAGE_NAME}
                                            languageConfig={editorLanguageConfig}
                                            themeName="selector-theme"
                                            value={cypherPreviewContent}
                                            readOnly
                                            options={{
                                                minimap: { enabled: false },
                                                lineNumbersMinChars: 3,
                                                quickSuggestions: false,
                                                suggestOnTriggerCharacters: false,
                                                renderWhitespace: "none",
                                            }}
                                        />
                                    </div>
                                </div>
                            )}
                        </form>
                    </TabsContent>

                    {/* ── Load CSV ─────────────────────────────────────── */}
                    {CSV_UPLOAD_ENABLED && (
                        <TabsContent value="load-csv" className="mt-2 flex-1 overflow-hidden mobile:overflow-visible">
                            {/* Step 1: pick and upload the CSV file */}
                            {!csvKey && (
                                <form ref={uploadCsvFormRef} onSubmit={onUploadCsvToTemp} className="flex h-full flex-col gap-4">
                                    <p className="text-sm text-muted-foreground">
                                        Upload a .csv file, then complete the{" "}
                                        <code className="rounded bg-border px-1 py-0.5 text-xs">LOAD CSV ... AS row</code>{" "}
                                        query body to import it into the graph.
                                    </p>
                                    <Dropzone
                                        filesCount
                                        className="flex-col"
                                        maxFiles={1}
                                        disabled={isLoading}
                                        onFileDrop={setCsvFiles}
                                        onDropRejected={handleCsvDropRejected}
                                        accept={ACCEPTED_CSV}
                                    />
                                    {csvFiles.length === 1 && (
                                        <div className="rounded-lg border border-border bg-secondary/30 px-3 py-2">
                                            <div className="flex items-center gap-2">
                                                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                                                    <FileSpreadsheet size={16} />
                                                </div>
                                                <div className="min-w-0 flex-1">
                                                    <p className="truncate text-sm font-medium" title={csvFiles[0].name}>
                                                        {csvFiles[0].name}
                                                    </p>
                                                    <p className="text-xs text-muted-foreground">
                                                        {formatFileSize(csvFiles[0].size)} · CSV file ready to upload
                                                    </p>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => setCsvFiles([])}
                                                    className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
                                                    title="Remove file"
                                                    aria-label="Remove selected CSV file"
                                                    disabled={isLoading}
                                                >
                                                    <X size={14} />
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                    {csvPreviewOpen && (
                                        <div className="rounded-lg border border-border bg-muted/30 p-2">
                                            <div className="mb-2 flex items-center justify-between">
                                                <p className="text-xs font-medium text-muted-foreground">Read-only file preview</p>
                                                <button
                                                    type="button"
                                                    onClick={() => setCsvPreviewOpen(false)}
                                                    className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-background/60 hover:text-foreground"
                                                >
                                                    Hide preview
                                                </button>
                                            </div>
                                            <div className="h-44 mobile:h-32 w-full rounded-md border border-border overflow-hidden">
                                                <EditorComponent
                                                    className="SofiaSans"
                                                    language="plaintext"
                                                    themeName="selector-theme"
                                                    value={csvPreviewContent}
                                                    readOnly
                                                    options={{
                                                        minimap: { enabled: false },
                                                        lineNumbersMinChars: 3,
                                                        quickSuggestions: false,
                                                        suggestOnTriggerCharacters: false,
                                                        renderWhitespace: "none",
                                                    }}
                                                />
                                            </div>
                                        </div>
                                    )}
                                </form>
                            )}

                            {/* Step 2: edit query and run */}
                            {csvKey && (
                                <form ref={loadCsvFormRef} onSubmit={onRunLoadCsv} className="flex h-full flex-col gap-4">
                                    <p className="text-sm text-muted-foreground">
                                        CSV uploaded. Complete the query below and click <strong>Run</strong>.
                                        The file will be deleted after the query finishes.
                                    </p>

                                    {/* Uploaded file display */}
                                    <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
                                        <FileSpreadsheet size={14} className="shrink-0 text-muted-foreground" />
                                        <span className="flex-1 truncate font-mono text-xs" title={csvFileName}>{csvFileName}</span>
                                    </div>

                                    {csvPreviewOpen && (
                                        <div className="rounded-lg border border-border bg-muted/30 p-2">
                                            <div className="mb-2 flex items-center justify-between">
                                                <p className="text-xs font-medium text-muted-foreground">Read-only file preview</p>
                                                <button
                                                    type="button"
                                                    onClick={() => setCsvPreviewOpen(false)}
                                                    className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-background/60 hover:text-foreground"
                                                >
                                                    Hide preview
                                                </button>
                                            </div>
                                            <div className="h-44 mobile:h-32 w-full rounded-md border border-border overflow-hidden">
                                                <EditorComponent
                                                    className="SofiaSans"
                                                    language="plaintext"
                                                    themeName="selector-theme"
                                                    value={csvPreviewContent}
                                                    readOnly
                                                    options={{
                                                        minimap: { enabled: false },
                                                        lineNumbersMinChars: 3,
                                                        quickSuggestions: false,
                                                        suggestOnTriggerCharacters: false,
                                                        renderWhitespace: "none",
                                                    }}
                                                />
                                            </div>
                                        </div>
                                    )}

                                    {/* Editable LOAD CSV query */}
                                    <div className="flex flex-col gap-1.5">
                                        <span className="text-sm font-medium">
                                            Cypher query
                                        </span>
                                        <label
                                            htmlFor="loadCsvWithHeaders"
                                            className="inline-flex items-center gap-2 text-xs text-muted-foreground"
                                        >
                                            <input
                                                id="loadCsvWithHeaders"
                                                type="checkbox"
                                                checked={csvWithHeaders}
                                                onChange={(e) => setCsvWithHeaders(e.target.checked)}
                                                disabled={isLoading}
                                                className="h-4 w-4 rounded border border-border bg-background align-middle"
                                            />
                                            Use CSV headers
                                        </label>
                                        <div className="rounded-md border bg-muted/40 px-3 py-2 overflow-x-auto">
                                            <code className="font-mono text-xs whitespace-pre">{loadCsvPrefix}</code>
                                        </div>
                                        <div className="h-36 mobile:h-32 w-full rounded-lg border border-border overflow-hidden" data-testid="loadCsvQuery">
                                            <EditorComponent
                                                className="SofiaSans"
                                                height="100%"
                                                language={CYPHER_LANGUAGE_NAME}
                                                languageConfig={editorLanguageConfig}
                                                themeName="selector-theme"
                                                options={{
                                                    ariaLabel: "Cypher query",
                                                    lineHeight: 22,
                                                    fontSize: 14,
                                                    lineNumbersMinChars: 3,
                                                    quickSuggestions: true,
                                                    suggestOnTriggerCharacters: true,
                                                    scrollBeyondLastLine: false,
                                                    wordWrap: "on",
                                                    renderWhitespace: "none"
                                                }}
                                                value={csvQuery}
                                                onChange={(value) => setCsvQuery(value ?? "")}
                                                onMount={handleLoadCsvEditorDidMount}
                                                readOnly={isLoading}
                                            />
                                        </div>
                                        <p className="text-xs text-muted-foreground">
                                            {csvWithHeaders ? (
                                                <>
                                                    Each CSV column is available as{" "}
                                                    <code className="rounded bg-muted px-1 py-0.5">row.columnName</code>.
                                                </>
                                            ) : (
                                                <>
                                                    Without headers, columns are available as{" "}
                                                    <code className="rounded bg-muted px-1 py-0.5">row[0]</code>,{" "}
                                                    <code className="rounded bg-muted px-1 py-0.5">row[1]</code>, ...
                                                </>
                                            )}
                                        </p>
                                    </div>

                                </form>
                            )}
                        </TabsContent>
                    )}
                </Tabs>
                {progressBar}
                {mode === "load-csv" && (
                    <div className="rounded-lg border border-border/80 bg-secondary/20 px-3 py-2">
                        <div className="flex items-center gap-2" aria-label="Load CSV steps">
                            {[
                                { id: 1, label: "Upload CSV" },
                                { id: 2, label: "Review & Run" },
                            ].map((step, index, allSteps) => {
                                const isDone = loadCsvStep > step.id;
                                const isActive = loadCsvStep === step.id;

                                return (
                                    <div key={step.id} className="flex min-w-0 flex-1 items-center gap-2">
                                        <span
                                            className={cn(
                                                "flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                                                isDone
                                                    ? "border-primary bg-primary text-primary-foreground"
                                                    : isActive
                                                        ? "border-primary text-primary"
                                                        : "border-border text-muted-foreground"
                                            )}
                                        >
                                            {isDone ? "✓" : step.id}
                                        </span>
                                        <span
                                            className={cn(
                                                "truncate text-xs font-medium",
                                                isActive ? "text-foreground" : "text-muted-foreground"
                                            )}
                                        >
                                            {step.label}
                                        </span>
                                        {index < allSteps.length - 1 && (
                                            <span
                                                className={cn(
                                                    "mx-1 h-px flex-1",
                                                    loadCsvStep > step.id ? "bg-primary/60" : "bg-border"
                                                )}
                                            />
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
                <div className="mt-3 border-t border-border/60" />
                {/* Three buttons do not fit side by side on a phone, so stack them
                    with the primary action last (closest to the thumb). */}
                <div className="mt-3 flex flex-wrap justify-end gap-3 mobile:flex-col mobile:gap-2">
                    {
                        footerViewAction && (
                            <Button
                                type="button"
                                label="View file"
                                title={footerViewAction.title}
                                className="rounded-lg border border-border px-4 py-[10px] hover:bg-background/60 mobile:w-full"
                                disabled={footerViewAction.disabled}
                                isLoading={footerViewAction.loading}
                                onClick={() => {
                                    if (footerViewAction.file) {
                                        void openFilePreview(footerViewAction.file, footerViewAction.uploadMode);
                                    }
                                }}
                            />
                        )
                    }
                    <CloseDialog className="mobile:w-full mobile:px-4" label="Cancel" title="Cancel upload" data-testid="uploadGraphCancel" disabled={isLoading} onClick={() => handleOpenChange(false)} />
                    <Button
                        type="button"
                        className="mobile:w-full mobile:px-4"
                        label={primaryAction.label}
                        title={primaryAction.title}
                        variant="Primary"
                        isLoading={isLoading}
                        indicator={indicator}
                        disabled={primaryAction.disabled}
                        data-testid={primaryAction.testId}
                        onClick={submitActiveForm}
                    />
                </div>
            </div>
        </DialogComponent>
    );
}
