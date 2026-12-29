import { NextRequest, NextResponse } from "next/server";
import path from "path";
import { Readable, Transform } from "stream";
import type { ReadableStream as NodeReadableStream } from "stream/web";
import { pipeline } from "stream/promises";
import fs from "fs";
import { randomUUID } from "crypto";
import Busboy from "busboy";
import { getCorsHeaders, resolveReadOnly, corsPreflight } from "../utils";
import { getClient } from "../auth/[...nextauth]/options";
import { StorageQuotaError, uploadUserId } from "../../lib/storageQuota";
import {
  expireUpload,
  getAllowedFileType,
  getUploadFilePath,
  getUploadOwner,
  getUploadsDirectory,
  validateContentFromPath,
  MAX_FILE_SIZE,
  uploadQuota,
} from "./file-validation";
import { DUMP_RESTORE_ENABLED } from "@/lib/graphUpload";

export const runtime = "nodejs";

// Small text/CSV/Cypher uploads are capped tightly (MAX_FILE_SIZE). A .dump is a
// binary blob that streams straight to disk and can legitimately be large, so it
// gets a separate, larger cap instead of being uncapped — an uncapped stream
// would let an authenticated user fill the disk.
const BINARY_EXTENSIONS = new Set([".dump"]);
const TEXT_LIKE_EXTENSIONS = new Set([".txt", ".cypher"]);
const MAX_DUMP_SIZE = 1024 * 1024 * 1024; // 1 GiB

export const OPTIONS = corsPreflight;

type StreamResult =
  | { ok: true; filename: string }
  | { ok: false; error: string; status: number };

function isMimeAllowed(extension: string, mimeType: string, allowedMimeTypes: readonly string[]): boolean {
  const normalized = mimeType.split(";")[0].trim().toLowerCase();

  if (allowedMimeTypes.some((allowed) => allowed.toLowerCase() === normalized)) {
    return true;
  }

  if (normalized === "application/octet-stream" && TEXT_LIKE_EXTENSIONS.has(extension)) {
    return true;
  }

  return false;
}

function parseUploadErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const normalized = message.toLowerCase();

  if (normalized.includes("boundary not found")) {
    return "Expected multipart/form-data with a boundary.";
  }
  if (normalized.includes("unexpected end of form")) {
    return "Malformed multipart body: upload ended before the form was complete.";
  }
  if (normalized.includes("unexpected end of multipart")) {
    return "Malformed multipart body: upload ended before all multipart data arrived.";
  }
  if (normalized.includes("unexpected end of file")) {
    return "Malformed multipart body: upload ended unexpectedly.";
  }
  if (normalized.includes("malformed part header")) {
    return "Malformed multipart body: invalid part headers.";
  }
  if (normalized.includes("unexpected token") || normalized.includes("invalid state")) {
    return "Malformed multipart body: request stream could not be parsed.";
  }

  const compact = message.replace(/\s+/g, " ").trim();
  if (compact) {
    return `Failed to parse upload: ${compact.slice(0, 200)}`;
  }

  return "Failed to parse upload.";
}

/** Stream the multipart body through busboy directly to disk. */
async function streamToDisk(
  request: NextRequest,
  userId: string
): Promise<StreamResult> {
  const { body } = request;
  if (!body) {
    return { ok: false, error: "Request body is missing.", status: 400 };
  }

  const contentType = request.headers.get("content-type") ?? "";

  const isMultipart = /^multipart\/form-data\b/i.test(contentType);
  const hasBoundary = /;\s*boundary=/i.test(contentType);

  if (!isMultipart || !hasBoundary) {
    return {
      ok: false,
      error: "Expected multipart/form-data with a boundary.",
      status: 400,
    };
  }

  return new Promise((resolve) => {
    let settled = false;
    let fileSeen = false;
    let busboyClosed = false;
    let storePending = false;
    let storeSettled = false;
    let storedFilename: string | null = null;
    let terminalError: { error: string; status: number } | null = null;

    const done = (result: StreamResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    // Record the first terminal problem; later ones don't override it.
    const recordError = (status: number, error: string) => {
      if (!terminalError) terminalError = { error, status };
    };

    // A refused file fails the upload, so stop reading the request there. The parser is done
    // then: with the file's stream destroyed, it may never close by itself.
    let source: Readable | null = null;
    let aborted = false;
    const stopReading = () => {
      if (aborted) return;
      aborted = true;
      busboyClosed = true;
      source?.destroy();
    };
    const rejectTooLarge = () => {
      recordError(413, "File is too large.");
      stopReading();
    };

    // Resolve only once busboy has closed AND any in-flight store has settled, so
    // a late partsLimit/filesLimit/fieldsLimit or parse error isn't missed by
    // returning success the moment the file stream ends.
    const settleIfReady = () => {
      if (!busboyClosed || (storePending && !storeSettled)) return;
      if (terminalError) {
        // A file may have been fully stored before a later part tripped a limit
        // (or a parse error occurred) — don't leave it orphaned on a failure.
        if (storedFilename) {
          const orphan = getUploadFilePath(storedFilename, userId);
          if (orphan) fs.unlink(orphan, () => {});
        }
        done({ ok: false, ...terminalError });
        return;
      }
      if (storedFilename) {
        done({ ok: true, filename: storedFilename });
        return;
      }
      done({ ok: false, error: "No file uploaded.", status: 400 });
    };

    let busboy: ReturnType<typeof Busboy>;
    try {
      const parserMaxFileSize = DUMP_RESTORE_ENABLED ? MAX_DUMP_SIZE : MAX_FILE_SIZE;
      // Conservative limits make the single-file upload contract explicit and cap
      // the DoS surface: at most one file part, no text fields, and a small ceiling
      // on total parts so a flood of parts can't tie up the parser.
      // Busboy emits "limit" at the ceiling, so allow one byte past the maximum.
      busboy = Busboy({
        headers: { "content-type": contentType },
        limits: { files: 1, fields: 0, parts: 10, fileSize: parserMaxFileSize + 1 },
      });
    } catch (err) {
      // A malformed/missing multipart content-type makes the parser throw on
      // construction — that's a bad request, not a server error.
      console.error("Busboy init error:", err);
      done({ ok: false, error: parseUploadErrorMessage(err), status: 400 });
      return;
    }

    busboy.on("file", (fieldname, fileStream, info) => {
      // Prevent unhandled 'error' events when the stream is destroyed on limits.
      fileStream.on("error", () => undefined);

      // Ignore unexpected field names and any file after the first, so a crafted
      // multipart body can't write extra files or stall the parser. Draining the
      // stream lets busboy finish parsing cleanly.
      if (fieldname !== "file" || fileSeen) {
        fileStream.resume();
        return;
      }
      fileSeen = true;

      const { filename: originalName, mimeType } = info;
      const extension = path.extname(originalName ?? "").toLowerCase();

      // Don't even stage a .dump while dump restore is disabled — there is no
      // consumer for it and it would otherwise allow large files onto disk.
      if (extension === ".dump" && !DUMP_RESTORE_ENABLED) {
        fileStream.resume();
        recordError(403, "Dump restore is temporarily disabled.");
        return;
      }

      const allowedFileType = getAllowedFileType(extension);

      if (!allowedFileType || !isMimeAllowed(extension, mimeType, allowedFileType.mimeTypes)) {
        fileStream.resume(); // drain so busboy can finish cleanly
        recordError(400, "Invalid file type.");
        return;
      }

      const filename = `${randomUUID()}${extension}`;
      const uploadsDir = getUploadsDirectory(userId);
      const filePath = getUploadFilePath(filename, userId);

      if (!filePath) {
        fileStream.resume();
        recordError(400, "Invalid file name.");
        return;
      }

      const tempFilePath = `${filePath}.tmp`;
      let sizeLimitHit = false;
      fileStream.on("limit", () => {
        sizeLimitHit = true;
        rejectTooLarge();
      });
      storePending = true;
      fs.promises
        .mkdir(uploadsDir, { recursive: true })
        .then(() => {
          if (sizeLimitHit) {
            fileStream.resume();
            storeSettled = true;
            settleIfReady();
            return;
          }
          const sizeLimit = BINARY_EXTENSIONS.has(extension) ? MAX_DUMP_SIZE : MAX_FILE_SIZE;
          let bytesWritten = 0;

          const sizeGuard = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              bytesWritten += chunk.length;
              if (bytesWritten > sizeLimit) {
                sizeLimitHit = true;
                rejectTooLarge();
              }
              callback(null, sizeLimitHit ? undefined : chunk);
            },
          });

          uploadQuota
            .store(getUploadOwner(userId), [tempFilePath, filePath], async (meter) => {
              await pipeline(fileStream, sizeGuard, meter, fs.createWriteStream(tempFilePath));
              if (!sizeLimitHit) {
                await fs.promises.rename(tempFilePath, filePath);
                storedFilename = filename;
              } else {
                await fs.promises.unlink(tempFilePath);
              }
              storeSettled = true;
              settleIfReady();
            })
            .catch(async (err: unknown) => {
              if (err instanceof StorageQuotaError) {
                recordError(err.status, err.message);
              } else if (!sizeLimitHit) {
                console.error("Stream pipeline error:", err);
                recordError(500, "Failed to store uploaded file.");
              }
              stopReading();
              await fs.promises.unlink(tempFilePath).catch((cleanupError: NodeJS.ErrnoException) => {
                if (cleanupError.code !== "ENOENT") console.error("Upload cleanup error:", cleanupError);
              });
              storeSettled = true;
              settleIfReady();
            });
        })
        .catch((err: unknown) => {
          fileStream.resume();
          console.error("mkdir uploads dir error:", err);
          recordError(500, "Failed to prepare upload directory.");
          storeSettled = true;
          settleIfReady();
        });
    });

    // Any busboy limit tripped while draining the rest of the body is a failure,
    // even after the accepted file part finished — settleIfReady applies it on close.
    busboy.on("filesLimit", () => recordError(400, "Only a single file may be uploaded."));
    busboy.on("fieldsLimit", () => recordError(400, "Unexpected form fields."));
    busboy.on("partsLimit", () => recordError(400, "Too many form parts."));

    // Fires once the whole multipart body has been parsed. Settle success only
    // now (and only if the store finished), so a late limit/parse error wins.
    busboy.on("close", () => {
      busboyClosed = true;
      settleIfReady();
    });

    busboy.on("error", (err) => {
      console.error("Busboy error:", err);
      recordError(400, parseUploadErrorMessage(err));
      busboyClosed = true;
      settleIfReady();
    });

    // Stream request.body → busboy without buffering the full body in memory.
    // Use pipeline (not a bare .pipe) so errors on the source stream — e.g. a
    // client disconnect mid-upload — are handled instead of being silently
    // dropped or surfacing as an unhandled 'error' event.
    source = Readable.fromWeb(body as NodeReadableStream<Uint8Array>);
    pipeline(source, busboy).catch((err: unknown) => {
      // An abort for an oversized file already recorded its 413.
      if (!aborted) console.error("Upload stream error:", err);
      recordError(400, parseUploadErrorMessage(err));
      busboyClosed = true;
      settleIfReady();
    });
  });
}

export async function POST(request: NextRequest) {
  try {
    const corsHeaders = getCorsHeaders(request);
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    // Uploads only feed graph-mutating flows (Cypher batch / dump restore), so
    // reject Read-Only users before staging anything to disk — matching every
    // other mutating graph route (resolveReadOnly).
    if (resolveReadOnly(request, session.user.role)) {
      return NextResponse.json(
        { error: "You do not have permission to upload files." },
        { status: 403, headers: corsHeaders }
      );
    }

    const userId = uploadUserId(session.user);
    // Always parse multipart and stream file bytes to disk.
    const result = await streamToDisk(request, userId);

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: corsHeaders });
    }

    const { filename } = result;
    const extension = path.extname(filename).toLowerCase();
    const filePath = getUploadFilePath(filename, userId);

    if (!filePath) {
      return NextResponse.json({ error: "Invalid file name." }, { status: 400, headers: corsHeaders });
    }

    // Post-write content validation (reads from disk — never buffers the upload).
    let valid: boolean;
    try {
      valid = await validateContentFromPath(extension, filePath);
    } catch (error) {
      // Don't leave the finalized (potentially sensitive) file on disk if the
      // validator itself throws — the outer catch would otherwise 500 and orphan it.
      await fs.promises.unlink(filePath).catch(() => {});
      throw error;
    }
    if (!valid) {
      await fs.promises.unlink(filePath).catch(() => {});
      return NextResponse.json({ error: "Invalid file contents." }, { status: 400, headers: corsHeaders });
    }

    expireUpload(filePath);

    return NextResponse.json(
      { id: filename, path: `/api/upload/${filename}`, status: 200 },
      { headers: corsHeaders }
    );
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500, headers: getCorsHeaders(request) }
    );
  }
}
