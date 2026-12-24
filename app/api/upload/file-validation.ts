import path from "path";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import { StorageQuota, positiveEnv } from "../../lib/storageQuota.ts";

const MB = 1024 * 1024;
export const MAX_FILE_SIZE = 5 * MB;

type AllowedFileType = {
  mimeTypes: readonly string[];
  contentType: string;
  validateContent: (file: File) => Promise<boolean>;
};

const UUID_FILE_NAME_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z0-9]+$/;

const UPLOADS_DIR_PREFIX = "falkordb-uploads-";
const UPLOADS_BASE_DIR = (() => {
  // Use a per-process random directory inside OS temp storage to avoid
  // predictable temp paths that static analysis flags as insecure.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), UPLOADS_DIR_PREFIX));
  fs.chmodSync(base, 0o700);
  return base;
})();

const userBytes = Math.max(positiveEnv("UPLOAD_MAX_USER_MB", 100, MB), MAX_FILE_SIZE);
export const uploadQuota = new StorageQuota(UPLOADS_BASE_DIR, {
  userBytes,
  totalBytes: Math.max(positiveEnv("UPLOAD_MAX_TOTAL_MB", 1024, MB), userBytes),
});

const MAX_TIMER_MS = 2 ** 31 - 1;
const uploadTtlMs = () => Math.min(positiveEnv("UPLOAD_TEMP_TTL_SECONDS", 3600, 1000), MAX_TIMER_MS);

/** Deletes an upload that no import used in time. An import deletes its file itself. */
export function expireUpload(filePath: string) {
  setTimeout(() => {
    fs.promises.unlink(filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") console.error("Failed to delete an expired upload:", error);
    });
  }, uploadTtlMs()).unref();
}

/**
 * Deletes expired uploads of earlier processes, whose timers died with them. Files of another
 * process that still runs are only touched at an age at which it deletes them itself.
 */
export async function deleteLeftoverUploads() {
  const expired = Date.now() - uploadTtlMs();
  const tmp = os.tmpdir();
  const dirs = (await fs.promises.readdir(tmp, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(UPLOADS_DIR_PREFIX))
    .map((entry) => path.join(tmp, entry.name));
  await Promise.all(dirs.map(async (dir) => {
    // Another user's directory cannot be read, and is not ours to clean.
    const files = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
    await Promise.all(files.filter((entry) => entry.isFile() && UUID_FILE_NAME_PATTERN.test(entry.name.replace(/\.tmp$/, "")))
      .map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name);
        const stat = await fs.promises.stat(file).catch(() => null);
        if (stat && stat.mtimeMs <= expired) await fs.promises.unlink(file).catch(() => undefined);
      }));
  }));
}

const cleanLeftovers = () => {
  deleteLeftoverUploads().catch((error) => console.error("Failed to delete old uploads:", error));
};
cleanLeftovers();
// By then, everything that an earlier process left has expired.
setTimeout(cleanLeftovers, uploadTtlMs()).unref();

function getUploadsDir() {
  return UPLOADS_BASE_DIR;
}

function getUserUploadsDir(userId: string) {
  return path.join(getUploadsDir(), getUploadOwner(userId));
}

/** The directory name of a user's uploads. */
export function getUploadOwner(userId: string) {
  return crypto.createHash("sha256").update(userId).digest("hex");
}

async function readFilePrefix(file: File, length: number) {
  const buffer = await file.slice(0, length).arrayBuffer();
  return new Uint8Array(buffer);
}

function matchesBytes(bytes: Uint8Array, signature: readonly number[], offset = 0) {
  if (bytes.length < offset + signature.length) {
    return false;
  }

  return signature.every((byte, index) => bytes[offset + index] === byte);
}

function matchesAscii(bytes: Uint8Array, value: string, offset = 0) {
  return matchesBytes(
    bytes,
    Array.from(value, (character) => character.charCodeAt(0)),
    offset
  );
}

async function hasPngSignature(file: File) {
  return matchesBytes(await readFilePrefix(file, 8), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

async function hasJpegSignature(file: File) {
  return matchesBytes(await readFilePrefix(file, 3), [0xff, 0xd8, 0xff]);
}

async function hasGifSignature(file: File) {
  const bytes = await readFilePrefix(file, 6);

  return matchesAscii(bytes, "GIF87a") || matchesAscii(bytes, "GIF89a");
}

async function hasWebpSignature(file: File) {
  const bytes = await readFilePrefix(file, 12);

  return matchesAscii(bytes, "RIFF") && matchesAscii(bytes, "WEBP", 8);
}

async function hasPdfSignature(file: File) {
  return matchesAscii(await readFilePrefix(file, 5), "%PDF-");
}

async function isNonEmptyBinaryFile(file: File) {
  return file.size > 0;
}

async function isUtf8TextFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());

  if (bytes.includes(0)) {
    return false;
  }

  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }

  return bytes.every((byte) => byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte >= 32);
}

export const ALLOWED_FILE_TYPES: Record<string, AllowedFileType> = {
  ".png": {
    mimeTypes: ["image/png"],
    contentType: "image/png",
    validateContent: hasPngSignature,
  },
  ".jpg": {
    mimeTypes: ["image/jpeg"],
    contentType: "image/jpeg",
    validateContent: hasJpegSignature,
  },
  ".jpeg": {
    mimeTypes: ["image/jpeg"],
    contentType: "image/jpeg",
    validateContent: hasJpegSignature,
  },
  ".gif": {
    mimeTypes: ["image/gif"],
    contentType: "image/gif",
    validateContent: hasGifSignature,
  },
  ".webp": {
    mimeTypes: ["image/webp"],
    contentType: "image/webp",
    validateContent: hasWebpSignature,
  },
  ".pdf": {
    mimeTypes: ["application/pdf"],
    contentType: "application/pdf",
    validateContent: hasPdfSignature,
  },
  ".txt": {
    mimeTypes: ["text/plain"],
    contentType: "text/plain",
    validateContent: isUtf8TextFile,
  },
  ".csv": {
    mimeTypes: ["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel"],
    contentType: "text/csv",
    validateContent: isUtf8TextFile,
  },
  ".cypher": {
    mimeTypes: ["text/plain", "application/octet-stream"],
    contentType: "text/plain",
    validateContent: isUtf8TextFile,
  },
  ".dump": {
    mimeTypes: ["application/octet-stream"],
    contentType: "application/octet-stream",
    validateContent: isNonEmptyBinaryFile,
  },
};

/** Validate a file that has already been written to disk, without buffering it as a File object. */
export async function validateContentFromPath(extension: string, filePath: string): Promise<boolean> {
  const fileType = getAllowedFileType(extension);
  if (!fileType) return false;

  // Open the file once and operate on the descriptor so the size check and the
  // read target the same inode. Re-resolving `filePath` for a separate stat and
  // readFile would be a time-of-check/time-of-use race (the path could be
  // swapped between the two calls).
  const handle = await fs.promises.open(filePath, "r");
  try {
    // Binary files — only require non-empty.
    if (extension === ".dump") {
      const stat = await handle.stat();
      return stat.size > 0;
    }

    // Read the saved file back into a File-like object so the existing validators work.
    // These are always text/image files and are already capped at MAX_FILE_SIZE.
    const buffer = await handle.readFile();
    const blob = new Blob([buffer]);
    const file = new File([blob], `file${extension}`);
    return fileType.validateContent(file);
  } finally {
    await handle.close();
  }
}

export function getAllowedFileType(extension: string) {
  return ALLOWED_FILE_TYPES[extension];
}

export function getUploadFilePath(filename: string, userId: string) {
  const uploadsDir = getUserUploadsDir(userId);
  const filePath = path.join(uploadsDir, filename);
  const relativePath = path.relative(uploadsDir, filePath);

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    return null;
  }

  return filePath;
}

export function getStoredUpload(filename: string, userId: string) {
  if (!UUID_FILE_NAME_PATTERN.test(filename)) {
    return null;
  }

  const extension = path.extname(filename).toLowerCase();
  const fileType = getAllowedFileType(extension);

  if (!fileType) {
    return null;
  }

  return {
    extension,
    filePath: getUploadFilePath(filename, userId),
    fileType,
  };
}

export function getUploadsDirectory(userId: string) {
  return getUserUploadsDir(userId);
}
