import { getClient } from "@/app/api/auth/[...nextauth]/options";
import { NextRequest, NextResponse } from "next/server";
import { quoteCypherIdentifier } from "@/lib/cypher";
import {
  addGraphElementLabel,
  removeGraphElementLabel,
  validateBody,
} from "../../../../validate-body";
import { getCorsHeaders, resolveReadOnly, corsPreflight } from "../../../../utils";
import { withTutorialDemoGraphLocks } from "../../../tutorial-demo-graph-coordinator";
import { tutorialDemoGraphLockErrorResponse } from "../../../tutorial-demo-graph-lock-response";

export const OPTIONS = corsPreflight;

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
      const validation = validateBody(removeGraphElementLabel, body);

      if (!validation.success) {
        return NextResponse.json({ message: validation.error }, { status: 400, headers: getCorsHeaders(request) });
      }

      if (isReadOnly) {
        return NextResponse.json(
          { message: "Forbidden: read-only connection" },
          { status: 403, headers: getCorsHeaders(request) }
        );
      }

      const { label } = validation.data;
      // A label cannot travel as a parameter, so it is quoted instead.
      const query = `MATCH (n) WHERE ID(n) = $id REMOVE n:${quoteCypherIdentifier(label)}`;
      const graph = client.selectGraph(graphId);

      await withTutorialDemoGraphLocks(client, user, [graphId],
        () => graph.query(query, { params: { id: elementId } }));

      return NextResponse.json(
        { message: "Label removed successfully" },
        { status: 200, headers: getCorsHeaders(request) }
      );
    } catch (error) {
      const lockResponse = tutorialDemoGraphLockErrorResponse(error, getCorsHeaders(request));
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
      const validation = validateBody(addGraphElementLabel, body);

      if (!validation.success) {
        return NextResponse.json({ message: validation.error }, { status: 400, headers: getCorsHeaders(request) });
      }

      if (isReadOnly) {
        return NextResponse.json(
          { message: "Forbidden: read-only connection" },
          { status: 403, headers: getCorsHeaders(request) }
        );
      }

      const { label } = validation.data;
      // A label cannot travel as a parameter, so it is quoted instead.
      const query = `MATCH (n) WHERE ID(n) = $id SET n:${quoteCypherIdentifier(label)}`;
      const graph = client.selectGraph(graphId);

      await withTutorialDemoGraphLocks(client, user, [graphId],
        () => graph.query(query, { params: { id: elementId } }));

      return NextResponse.json(
        { message: "Label added successfully" },
        { status: 200, headers: getCorsHeaders(request) }
      );
    } catch (error) {
      const lockResponse = tutorialDemoGraphLockErrorResponse(error, getCorsHeaders(request));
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
