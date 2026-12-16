import { NextResponse } from "next/server";
import { getClient } from "@/app/api/auth/[...nextauth]/options";
import { getCorsHeaders, corsPreflight } from "@/app/api/utils";
import { parseClusterNodes, parseInfoField, parseServerMode } from "@/lib/connectionInfo";

export const OPTIONS = corsPreflight;

export async function GET(request: Request) {
  try {
    const session = await getClient(request);

    if (session instanceof NextResponse) {
      return session;
    }

    const { client } = session;
    const connection = await client.connection;

    const info = await connection.info();
    const clusterEnabled = parseServerMode(info) === "cluster";
    const replicationInfo = await connection.info("replication");
    const connectedSlaves = Number(parseInfoField(replicationInfo, "connected_slaves") ?? "0");
    const role = parseInfoField(replicationInfo, "role") ?? "master";

    const result: Record<string, unknown> = {};

    if (clusterEnabled) {
      try {
        const clusterNodesRaw: string = await connection.sendCommand(["CLUSTER", "NODES"]) as string;
        result.clusterNodes = parseClusterNodes(clusterNodesRaw);
      } catch (err) {
        console.error("Failed to get cluster details:", err);
      }
    } else if (role === "master" && connectedSlaves > 0) {
      result.sentinelRole = "master";
      result.sentinelReplicas = connectedSlaves;
    } else if (role === "slave" || role === "replica") {
      result.sentinelRole = "replica";
      result.sentinelMasterHost = parseInfoField(replicationInfo, "master_host");
      const parsedPort = Number(parseInfoField(replicationInfo, "master_port") ?? "0");
      result.sentinelMasterPort = Number.isFinite(parsedPort) ? parsedPort : 0;
    }

    return NextResponse.json({ result }, { status: 200, headers: getCorsHeaders(request) });
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500, headers: getCorsHeaders(request) }
    );
  }
}
