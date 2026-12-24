import { NextResponse } from "next/server";
import { getClient } from "@/app/api/auth/[...nextauth]/options";
import { getCorsHeaders, corsPreflight } from "@/app/api/utils";
import { isTokenStorageGraph } from "@/lib/tokenStorageGraph";

export const OPTIONS = corsPreflight;

// eslint-disable-next-line import/prefer-default-export, @typescript-eslint/no-unused-vars
export async function GET(request: Request) {
  try {
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { client } = session;

    try {
      const result = await client.list();

      // The schema view derives its structure from the graph itself, so nothing
      // writes a `<name>_schema` graph any more. Deployments upgraded from the
      // versions that did still hold them, and they are not graphs the user
      // picked — keep hiding them rather than re-exposing them here.
      // The token graph, when tokens are stored in this database, is not the user's either.
      const graphNames = result.filter((name) => !name.endsWith("_schema") && !isTokenStorageGraph(name));

      return NextResponse.json({ opts: graphNames }, { status: 200, headers: getCorsHeaders(request) });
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
