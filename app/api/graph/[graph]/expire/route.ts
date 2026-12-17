import { getClient } from "@/app/api/auth/[...nextauth]/options";
import { NextResponse, NextRequest } from "next/server";
import { ErrorReply } from "@redis/client";
import { expireTutorialGraph, validateBody } from "../../../validate-body";
import { getCorsHeaders, corsPreflight, resolveReadOnly } from "../../../utils";
import {
  acquireTutorialDemoGraphLocks,
  TutorialDemoGraphLockConflictError,
  TutorialDemoGraphLockUnavailableError,
} from "../../tutorial-demo-graph-lock";
import { renewTutorialDemoGraph, tutorialDemoGraphExpiry } from "../../tutorial-ttl";
import { isTutorialDemoGraphName } from "@/lib/tutorialDemoGraphs";

export const OPTIONS = corsPreflight;

function lockErrorResponse(error: unknown, headers: HeadersInit): NextResponse | null {
  if (error instanceof TutorialDemoGraphLockConflictError) {
    const message = error.reason === "contended"
      ? "Another tutorial request is modifying this graph; retry shortly"
      : "Tutorial graph changed during this operation; retry";
    return NextResponse.json({ message }, { status: 409, headers });
  }
  if (error instanceof TutorialDemoGraphLockUnavailableError) {
    console.error("Tutorial graph lock commands failed:", error);
    return NextResponse.json(
      { message: "Tutorial graph operations are temporarily unavailable" },
      { status: 503, headers },
    );
  }
  return null;
}

/**
 * Sets how long a tutorial demo graph lives from now, so demo graphs left behind by a closed
 * tab expire on their own. Only tutorial demo graph names are accepted; the open tutorial calls
 * this periodically to keep its graphs alive.
 *
 * @param request - The incoming request; the JSON body must include `ttl` (whole seconds, 60 to 86400).
 * @param params - A promise resolving to `{ graph: string }`, the demo graph name.
 * @returns `{ message }` on success; 400 for invalid input or a refused PEXPIRE, 403 for read-only users, 404 when the graph does not exist, 409 for lock conflicts or graphs without an expiry, and 503 when lock commands are unavailable.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ graph: string }> }
) {
  try {
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { client, user } = session;
    const { graph: graphId } = await params;
    const headers = getCorsHeaders(request);

    if (resolveReadOnly(request, user.role)) {
      return NextResponse.json({ message: "Read-only users cannot change a graph's expiry" }, { status: 403, headers });
    }

    if (!isTutorialDemoGraphName(graphId)) {
      return NextResponse.json({ message: "Only tutorial demo graphs can expire" }, { status: 400, headers });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ message: "Invalid JSON body" }, { status: 400, headers });
    }

    const validation = validateBody(expireTutorialGraph, body);

    if (!validation.success) {
      return NextResponse.json({ message: validation.error }, { status: 400, headers });
    }

    try {
      const lease = await acquireTutorialDemoGraphLocks(client, [graphId]);
      try {
        lease.assertOwned();
        const expiry = await tutorialDemoGraphExpiry(client, graphId);

        if (expiry === "missing") {
          return NextResponse.json({ message: `${graphId} graph not found` }, { status: 404, headers });
        }

        // Renews an expiry that is still running; it never makes a persistent graph expire.
        if (expiry === "persistent" || expiry === "not-graph") {
          return NextResponse.json({ message: `${graphId} graph has no expiry to renew` }, { status: 409, headers });
        }

        lease.assertOwned();
        if (!await renewTutorialDemoGraph(client, graphId, validation.data.ttl)) {
          // It lost its expiry, or went away, between the read and the renewal: report what it is now.
          const current = await tutorialDemoGraphExpiry(client, graphId);
          return current === "persistent" || current === "not-graph"
            ? NextResponse.json({ message: `${graphId} graph has no expiry to renew` }, { status: 409, headers })
            : NextResponse.json({ message: `${graphId} graph not found` }, { status: 404, headers });
        }

        return NextResponse.json({ message: `${graphId} graph expiry updated` }, { headers });
      } finally {
        await lease.release();
      }
    } catch (error) {
      const lockResponse = lockErrorResponse(error, headers);
      if (lockResponse) return lockResponse;
      // The server refused the command (for example an ACL without PEXPIRE). Anything else, such as
      // a lost connection, is not the caller's fault and must not leak its details.
      if (!(error instanceof ErrorReply)) throw error;
      console.error(error);
      return NextResponse.json({ message: error.message }, { status: 400, headers });
    }
  } catch (err) {
    const lockResponse = lockErrorResponse(err, getCorsHeaders(request));
    if (lockResponse) return lockResponse;
    console.error(err);
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500, headers: getCorsHeaders(request) }
    );
  }
}
