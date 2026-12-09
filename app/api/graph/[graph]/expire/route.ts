import { getClient } from "@/app/api/auth/[...nextauth]/options";
import { NextResponse, NextRequest } from "next/server";
import { expireTutorialGraph, validateBody } from "../../../validate-body";
import { getCorsHeaders, corsPreflight, resolveReadOnly } from "../../../utils";
import { expireTutorialDemoGraph } from "../../tutorial-ttl";
import { isTutorialDemoGraphName } from "@/lib/tutorialDemoGraphs";

export const OPTIONS = corsPreflight;

/**
 * Sets how long a tutorial demo graph lives from now, so demo graphs left behind by a closed
 * tab expire on their own. Only tutorial demo graph names are accepted; the open tutorial calls
 * this periodically to keep its graphs alive.
 *
 * @param request - The incoming request; the JSON body must include `ttl` (whole seconds, 60 to 86400).
 * @param params - A promise resolving to `{ graph: string }`, the demo graph name.
 * @returns `{ message }` on success; 400 for a bad body or a name that is not a demo graph, 403 for read-only users, 404 when the graph does not exist.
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

    try {
      const validation = validateBody(expireTutorialGraph, await request.json());

      if (!validation.success) {
        return NextResponse.json({ message: validation.error }, { status: 400, headers });
      }

      if (!await expireTutorialDemoGraph(client, graphId, validation.data.ttl)) {
        return NextResponse.json({ message: `${graphId} graph not found` }, { status: 404, headers });
      }

      return NextResponse.json({ message: `${graphId} graph expiry updated` }, { headers });
    } catch (error) {
      console.error(error);
      return NextResponse.json(
        { message: (error as Error).message },
        { status: 400, headers }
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
