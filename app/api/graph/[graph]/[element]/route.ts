import { NextRequest, NextResponse } from "next/server";
import { getClient } from "@/app/api/auth/[...nextauth]/options";
import { quoteCypherIdentifier } from "@/lib/cypher";
import {
  createGraphElement,
  deleteGraphElement,
  validateBody,
} from "../../../validate-body";
import { getCorsHeaders, resolveReadOnly, resolveGraphReadOnly, corsPreflight } from "../../../utils";
import {
  buildNodeExpansionQuery,
  getNodeExpansionCompleteness,
  limitNodeExpansionResult,
  parseNodeExpansionLimit,
  parseServerResultSetLimit,
} from "@/lib/graphExpansion";

export const OPTIONS = corsPreflight;

// eslint-disable-next-line import/prefer-default-export
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ graph: string; element: string }> }
) {
  try {
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { client, user } = session;
    const { graph: graphId, element } = await params;
    const elementId = Number(element);
    const isReadOnly = resolveGraphReadOnly(request, user.role, graphId);

    try {
      const limit = parseNodeExpansionLimit(request.nextUrl.searchParams.get("expansionLimit"));
      const graph = client.selectGraph(graphId);
      const query = buildNodeExpansionQuery(limit);
      const readServerLimit = async () => {
        try {
          const connection = await client.connection;
          const serverInfo = await connection.info("server");
          const serverLimit = parseServerResultSetLimit(
            await connection.falkordb.configGet("RESULTSET_SIZE"),
            serverInfo
          );
          return { connection, serverLimit };
        } catch (error) {
          if (error instanceof Error && error.message.startsWith("NOPERM")) {
            console.warn("RESULTSET_SIZE is unavailable to this connection while expanding a node.");
          } else {
            console.error("Could not read RESULTSET_SIZE while expanding a node:", error);
          }
          return null;
        }
      };
      const serverLimitBefore = await readServerLimit();

      const result = isReadOnly
        ? await graph.roQuery(query, { params: { id: elementId } })
        : await graph.query(query, { params: { id: elementId } });

      if (!Array.isArray(result.data)) {
        throw new TypeError("Node expansion query returned invalid result data.");
      }
      const serverLimitAfter = serverLimitBefore ? await readServerLimit() : null;
      const completeness = getNodeExpansionCompleteness(
        result.data.length,
        limit,
        serverLimitBefore?.serverLimit ?? null,
        serverLimitBefore?.connection === serverLimitAfter?.connection
          ? serverLimitAfter?.serverLimit ?? null
          : null
      );
      const { result: boundedResult } = limitNodeExpansionResult(result, limit);

      return NextResponse.json(
        { result: boundedResult, completeness },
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

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ graph: string; element: string }> }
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
      const body = await request.json();

      // Validate request body
      const validation = validateBody(createGraphElement, body);

      if (!validation.success) {
        return NextResponse.json(
          { message: validation.error },
          { status: 400, headers: getCorsHeaders(request) }
        );
      }

      const { type, label, attributes, selectedNodes } = validation.data;

      if (!type) {
        if (!selectedNodes || selectedNodes.length !== 2)
          throw new Error("Selected nodes are required");

        if (label.length === 0) throw new Error("Label is required");
      }

      if (isReadOnly) {
        return NextResponse.json(
          { message: "Forbidden: read-only connection" },
          { status: 403, headers: getCorsHeaders(request) }
        );
      }

      const graph = client.selectGraph(graphId);
      // Labels and property keys cannot travel as parameters, so they are
      // quoted; the values do travel as parameters, named by position so the
      // key itself never reaches the query text unquoted.
      const properties =
        attributes.length > 0
          ? ` {${attributes
              .map(([k], i) => `${quoteCypherIdentifier(k)}: $attr_${i}`)
              .join(",")}}`
          : "";
      const query = type
        ? `CREATE (n${
            label.length > 0
              ? `:${label.map(quoteCypherIdentifier).join(":")}`
              : ""
          }${properties}) RETURN n`
        : `MATCH (a), (b) WHERE ID(a) = $nodeA AND ID(b) = $nodeB CREATE (a)-[e:${quoteCypherIdentifier(
            label[0]
          )}${properties}]->(b) RETURN e`;

      const queryParams: Record<string, string | number | boolean> = {};
      if (!type && selectedNodes) {
        queryParams.nodeA = selectedNodes[0].id;
        queryParams.nodeB = selectedNodes[1].id;
      }
      attributes.forEach(([, v], i) => {
        queryParams[`attr_${i}`] = v;
      });

      const result = await graph.query(query, { params: queryParams });

      return NextResponse.json({ result }, { status: 200, headers: getCorsHeaders(request) });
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

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ graph: string; element: string }> }
) {
  try {
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { client, user } = session;
    const { graph: graphId, element } = await params;
    const elementId = Number(element);
    const isReadOnly = resolveReadOnly(request, user.role);

    try {
      const body = await request.json();

      // Validate request body
      const validation = validateBody(deleteGraphElement, body);

      if (!validation.success) {
        return NextResponse.json(
          { message: validation.error },
          { status: 400, headers: getCorsHeaders(request) }
        );
      }

      const { type } = validation.data;
      const graph = client.selectGraph(graphId);
      if (isReadOnly) {
        return NextResponse.json(
          { message: "Forbidden: read-only connection" },
          { status: 403, headers: getCorsHeaders(request) }
        );
      }

      const query = type
        ? `MATCH (n) WHERE ID(n) = $id DELETE n`
        : `MATCH ()-[e]->() WHERE ID(e) = $id DELETE e`;

      await graph.query(query, { params: { id: elementId } });

      return NextResponse.json(
        { message: "Element deleted successfully" },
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
