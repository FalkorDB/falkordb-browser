import { NextRequest, NextResponse } from "next/server";
import type { FalkorDB } from "falkordb";
import { getClient } from "@/app/api/auth/[...nextauth]/options";
import { renameGraph, validateBody } from "../../validate-body";
import { getCorsHeaders, resolveReadOnly, runQuery, corsPreflight } from "../../utils";
import { QueryInputError, queryStream, queryStreamError } from "../../query-stream";
import { expireTutorialDemoGraph, tutorialDemoGraphExpiry } from "../tutorial-ttl";
import { isTutorialDemoGraphName, parseTutorialDemoGraphTtl } from "@/lib/tutorialDemoGraphs";
import { hasLoadCsvKeywords } from "@/lib/readOnlyLoadCsv";
import { TOKEN_GRAPH_NOT_FOUND, isTokenStorageGraph } from "@/lib/tokenStorageGraph";

export const OPTIONS = corsPreflight;

// FalkorDB runs LOAD CSV inside GRAPH.RO_QUERY, so a read-only session could make the
// database read files in its import folder or fetch URLs. Refused before the query runs.
const READ_ONLY_LOAD_CSV = "Read-only users cannot run LOAD CSV";

async function streamQuery(
  request: NextRequest,
  client: FalkorDB,
  graphId: string,
  query: string | null,
  timeout: number,
  isReadOnly: boolean,
  ttl: number | null = null,
): Promise<Response> {
  return queryStream(request.signal, async () => {
    if (!query) throw new QueryInputError("Missing parameter query");
    if (Number.isNaN(timeout)) throw new QueryInputError("Invalid parameter timeout");

    const graph = client.selectGraph(graphId);
    // Only a graph this request creates gets an expiry; an existing one keeps whatever it has.
    const createsGraph = ttl !== null && !isReadOnly
      && await tutorialDemoGraphExpiry(client, graphId).then((expiry) => expiry === "missing", (error) => {
        console.error("Could not tell whether the tutorial graph exists, so it gets no expiry", error);
        return false;
      });
    const result = await runQuery(graph, query, isReadOnly, { TIMEOUT: timeout });
    if (createsGraph) {
      // Best effort: a user whose ACL lacks PEXPIRE can still run the tutorial, its graphs just do not expire on their own.
      await expireTutorialDemoGraph(client, graphId, ttl).catch((error) => console.error("Could not set the tutorial graph expiry", error));
    }
    return result;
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
        const graph = client.selectGraph(graphId);

        await graph.delete();

        return NextResponse.json(
          { message: `${graphId} graph deleted` },
          { headers: getCorsHeaders(request) }
        );
      }
    } catch (error) {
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
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json") {
        const content = (await request.text()).trim();
        const body = (content ? JSON.parse(content) : null) as { query?: unknown; timeout?: unknown; ttl?: unknown } | null;
        // A ttl is only meaningful with a query on a demo graph, so reject it instead of
        // letting a body without a query fall through to the plain create path and ignore it.
        const ttl = body && typeof body === "object" && body.ttl !== undefined ? parseTutorialDemoGraphTtl(body.ttl) : null;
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
          if (isReadOnly && hasLoadCsvKeywords(body.query)) {
            return NextResponse.json(
              { message: READ_ONLY_LOAD_CSV },
              { status: 403, headers: getCorsHeaders(request) }
            );
          }
          const timeout = Number(body.timeout ?? 0) * 1000;
          return streamQuery(request, client, graphId, body.query, timeout, isReadOnly, ttl);
        }
      }

      const graph = client.selectGraph(graphId);

      if (isReadOnly) await graph.roQuery("RETURN 1");
      else await graph.query("RETURN 1");

      return NextResponse.json(
        { message: "Graph created successfully" },
        { status: 200, headers: getCorsHeaders(request) }
      );
    } catch (error) {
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

      // The proxy refuses the token graph as the target; the source comes from the body.
      if (isTokenStorageGraph(sourceName)) {
        return NextResponse.json(TOKEN_GRAPH_NOT_FOUND, { status: 404, headers: getCorsHeaders(request) });
      }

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

      const data = await (
        await client.connection
      ).renameNX(sourceName, graphId);

      if (!data) throw new Error(`${graphId} already exists`);

      return NextResponse.json({ data }, { status: 200, headers: getCorsHeaders(request) });
    } catch (error) {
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

    const { client, user } = session;
    const { graph: graphId } = await params;
    const query = request.nextUrl.searchParams.get("query");
    // GET always runs GRAPH.RO_QUERY; only a read-only session is refused LOAD CSV.
    if (query && resolveReadOnly(request, user.role) && hasLoadCsvKeywords(query)) {
      return queryStreamError(Response.json({ message: READ_ONLY_LOAD_CSV }, { status: 403 }), headers);
    }
    const timeout = Number(request.nextUrl.searchParams.get("timeout")) * 1000;
    return streamQuery(request, client, graphId, query, timeout, true);
  } catch (error) {
    console.error(error);
    return queryStreamError(Response.json({ message: "Internal server error" }, { status: 500 }), headers);
  }
}
