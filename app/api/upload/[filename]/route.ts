import { getClient } from "@/app/api/auth/[...nextauth]/options";
import fs from "fs";
import { NextRequest, NextResponse } from "next/server";
import { getCorsHeaders, corsPreflight } from "../../utils";
import { getStoredUpload, MAX_FILE_SIZE } from "../file-validation";
import { uploadUserId } from "@/app/lib/storageQuota";

function hasErrorCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

export const OPTIONS = corsPreflight;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const corsHeaders = getCorsHeaders(request);
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { filename } = await params;
    const upload = getStoredUpload(filename, uploadUserId(session.user));

    if (!upload?.filePath) {
      return NextResponse.json({ message: "File not found." }, { status: 404, headers: corsHeaders });
    }

    let fh: fs.promises.FileHandle | undefined;
    try {
      fh = await fs.promises.open(upload.filePath, "r");
      const stats = await fh.stat();

      if (!stats.isFile()) {
        return NextResponse.json({ message: "File not found." }, { status: 404, headers: corsHeaders });
      }

      if (stats.size > MAX_FILE_SIZE) {
        return NextResponse.json({ message: "File is too large." }, { status: 413, headers: corsHeaders });
      }

      const fileBuffer = await fh.readFile();

      return new NextResponse(new Blob([new Uint8Array(fileBuffer)], { type: upload.fileType.contentType }), {
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type": upload.fileType.contentType,
          "Content-Disposition": `attachment; filename="${filename}"`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
        },
      });
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) {
        return NextResponse.json({ message: "File not found." }, { status: 404, headers: corsHeaders });
      }

      throw error;
    } finally {
      await fh?.close();
    }
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { message: "Failed to download uploaded file." },
      { status: 500, headers: getCorsHeaders(request) }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const corsHeaders = getCorsHeaders(request);
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { filename } = await params;
    const upload = getStoredUpload(filename, uploadUserId(session.user));

    if (!upload?.filePath) {
      return NextResponse.json({ message: "File not found." }, { status: 404, headers: corsHeaders });
    }

    try {
      await fs.promises.unlink(upload.filePath);
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) {
        return NextResponse.json({ message: "File not found." }, { status: 404, headers: corsHeaders });
      }

      throw error;
    }

    return new NextResponse(null, { status: 204, headers: corsHeaders });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { message: "Failed to delete uploaded file." },
      { status: 500, headers: getCorsHeaders(request) }
    );
  }
}
