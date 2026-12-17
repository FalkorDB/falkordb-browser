import { NextRequest, NextResponse } from "next/server";
import type { FalkorDB } from "falkordb";
import { getClient } from "@/app/api/auth/[...nextauth]/options";
import { renameGraph, validateBody } from "../../validate-body";
import { getCorsHeaders, resolveReadOnly, runQuery, corsPreflight } from "../../utils";
import { QueryInputError, queryStream, queryStreamError } from "../../query-stream";
import { expireTutorialDemoGraph, tutorialDemoGraphExpiry } from "../tutorial-ttl";
import {
  acquireTutorialDemoGraphLocks,
  TutorialDemoGraphLockConflictError,
  TutorialDemoGraphLockUnavailableError,
  type TutorialDemoGraphLockLease,
} from "../tutorial-demo-graph-lock";
import { isTutorialDemoGraphName, parseTutorialDemoGraphTtl } from "@/lib/tutorialDemoGraphs";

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

async function streamQuery(
  request: NextRequest,
  client: FalkorDB,
  graphId: string,
  query: string | null,
  timeout: number,
  isReadOnly: boolean,
  ttl: number | null = null,
  lease?: TutorialDemoGraphLockLease,
): Promise<Response> {
  return queryStream(request.signal, async () => {
    try {
      if (!query) throw new QueryInputError("Missing parameter query");
      if (Number.isNaN(timeout)) throw new QueryInputError("Invalid parameter timeout");

      lease?.assertOwned();
      const graph = client.selectGraph(graphId);
      // Only a graph this request creates gets an expiry; an existing one keeps whatever it has.
      const createsGraph = ttl !== null && !isReadOnly
        && await tutorialDemoGraphExpiry(client, graphId).then((expiry) => expiry === "missing", (error) => {
          console.error("Could not tell whether the tutorial graph exists, so it gets no expiry", error);
          return false;
        });
      const result = await runQuery(graph, query, isReadOnly, { TIMEOUT: timeout });
      lease?.assertOwned();
      if (createsGraph) {
        // Best effort: a user whose ACL lacks PEXPIRE can still run the tutorial, its graphs just do not expire on their own.
        await expireTutorialDemoGraph(client, graphId, ttl).catch((error) => console.error("Could not set the tutorial graph expiry", error));
      }
      return result;
    } finally {
      if (lease) await lease.release();
    }
  }, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      ...getCorsHeaders(request),
  });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ graph: string }> }
) {
  try {
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { client } = session;

    const { graph: graphId } = await params;

    try {
      if (graphId) {
        const lease = await acquireTutorialDemoGraphLocks(client, [graphId]);
        try {
          lease.assertOwned();
          const graph = client.selectGraph(graphId);
          await graph.delete();
          return NextResponse.json(
            { message: `${graphId} graph deleted` },
            { headers: getCorsHeaders(request) }
          );
        } finally {
          await lease.release();
        }
      }
    } catch (error) {
      const lockResponse = lockErrorResponse(error, getCorsHeaders(request));
      if (lockResponse) return lockResponse;
      console.error(error);
      return NextResponse.json(
        { message: (error as Error).message },
        { status: 400, headers: getCorsHeaders(request) }
      );
    }
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500, headers: getCorsHeaders(request) }
    );
  }
}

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
    const isReadOnly = resolveReadOnly(request, user.role);

    try {
      let query: string | undefined;
      let timeout = 0;
      let ttl: number | null = null;
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json") {
        const content = (await request.text()).trim();
        const body = (content ? JSON.parse(content) : null) as { query?: unknown; timeout?: unknown; ttl?: unknown } | null;
        // A ttl is only meaningful with a query on a demo graph, so reject it instead of
        // letting a body without a query fall through to the plain create path and ignore it.
        ttl = body && typeof body === "object" && body.ttl !== undefined ? parseTutorialDemoGraphTtl(body.ttl) : null;
        if (body && typeof body === "object" && body.ttl !== undefined
          && (ttl === null || body.query === undefined || !isTutorialDemoGraphName(graphId))) {
          return NextResponse.json(
            { message: "Invalid parameter ttl" },
            { status: 400, headers: getCorsHeaders(request) }
          );
        }
        if (body && typeof body === "object" && body.query !== undefined) {
          if (typeof body.query !== "string") {
            return NextResponse.json(
              { message: "Invalid parameter query" },
              { status: 400, headers: getCorsHeaders(request) }
            );
          }
          query = body.query;
          timeout = Number(body.timeout ?? 0) * 1000;
        }
      }

      const lease = !isReadOnly && isTutorialDemoGraphName(graphId)
        ? await acquireTutorialDemoGraphLocks(client, [graphId])
        : undefined;
      if (query !== undefined) {
        if (lease && request.signal.aborted) {
          await lease.release();
          return streamQuery(request, client, graphId, query, timeout, isReadOnly, ttl);
        }
        return streamQuery(request, client, graphId, query, timeout, isReadOnly, ttl, lease);
      }

      try {
        lease?.assertOwned();
        const graph = client.selectGraph(graphId);
        if (isReadOnly) await graph.roQuery("RETURN 1");
        else await graph.query("RETURN 1");
        lease?.assertOwned();

        return NextResponse.json(
          { message: "Graph created successfully" },
          { status: 200, headers: getCorsHeaders(request) }
        );
      } finally {
        if (lease) await lease.release();
      }
    } catch (error) {
      const lockResponse = lockErrorResponse(error, getCorsHeaders(request));
      if (lockResponse) return lockResponse;
      console.error(error);
      return NextResponse.json(
        { message: (error as Error).message },
        { status: 400, headers: getCorsHeaders(request) }
      );
    }
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500, headers: getCorsHeaders(request) }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ graph: string }> }
) {
  try {
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { client } = session;

    const { graph: graphId } = await params;

    try {
      const body = await request.json();

      // Validate request body
      const validation = validateBody(renameGraph, body);

      if (!validation.success) {
        return NextResponse.json(
          { message: validation.error },
          { status: 400, headers: getCorsHeaders(request) }
        );
      }

      const { sourceName } = validation.data;

      const lease = await acquireTutorialDemoGraphLocks(client, [sourceName, graphId]);
      try {
        lease.assertOwned();
        if (isTutorialDemoGraphName(sourceName)) {
          const expiry = await tutorialDemoGraphExpiry(client, sourceName);
          if (expiry === "not-graph") {
            return NextResponse.json({ message: "Source key is not a graph" }, { status: 400, headers: getCorsHeaders(request) });
          }
          if (expiry === "expiring" && !isTutorialDemoGraphName(graphId)) {
            return NextResponse.json(
              { message: "Tutorial sample graphs expire and cannot be renamed; duplicate the graph to keep a copy" },
              { status: 400, headers: getCorsHeaders(request) }
            );
          }
        }

        lease.assertOwned();
        const data = await (
          await client.connection
        ).renameNX(sourceName, graphId);

        if (!data) throw new Error(`${graphId} already exists`);

        return NextResponse.json({ data }, { status: 200, headers: getCorsHeaders(request) });
      } finally {
        await lease.release();
      }
    } catch (error) {
      const lockResponse = lockErrorResponse(error, getCorsHeaders(request));
      if (lockResponse) return lockResponse;
      console.error(error);
      return NextResponse.json(
        { message: (error as Error).message },
        { status: 400, headers: getCorsHeaders(request) }
      );
    }
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500, headers: getCorsHeaders(request)  }
    );
  }
}

// GET is always read-only; both query transports share the same SSE lifecycle.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ graph: string }> }
) {
  const headers = {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    ...getCorsHeaders(request),
  };

  try {
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return queryStreamError(session, headers);
    }

    const { client } = session;
    const { graph: graphId } = await params;
    const query = request.nextUrl.searchParams.get("query");
    const timeout = Number(request.nextUrl.searchParams.get("timeout")) * 1000;
    return streamQuery(request, client, graphId, query, timeout, true);
  } catch (error) {
    console.error(error);
    return queryStreamError(Response.json({ message: "Internal server error" }, { status: 500 }), headers);
  }
}
