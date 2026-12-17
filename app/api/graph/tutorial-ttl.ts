import { ErrorReply } from "@redis/client";
import { isTutorialDemoGraphName } from "../../../lib/tutorialDemoGraphs.ts";

type ExpiryConnection = {
  pTTL(key: string): Promise<unknown>;
  pExpire(key: string, milliseconds: number, mode?: "XX"): Promise<unknown>;
};
type ExpiryClient = {
  connection: Promise<ExpiryConnection>;
  selectGraph(name: string): { roQuery(query: string): Promise<unknown> };
};

// Returns whether the graph exists and now expires. Only tutorial demo names can be
// given an expiry, so this can never schedule a user's own graph for deletion.
export async function expireTutorialDemoGraph(client: Pick<ExpiryClient, "connection">, graphId: string, ttlSeconds: number): Promise<boolean> {
  if (!isTutorialDemoGraphName(graphId)) return false;
  return Boolean(await (await client.connection).pExpire(graphId, ttlSeconds * 1000));
}

// Renews an expiry that is still running and reports whether it did. XX makes that one atomic step, so a
// key that lost its expiry since it was last read is not given one. Servers without XX fail closed:
// an unconditional renewal could make a persistent graph eligible for deletion.
export async function renewTutorialDemoGraph(client: Pick<ExpiryClient, "connection">, graphId: string, ttlSeconds: number): Promise<boolean> {
  if (!isTutorialDemoGraphName(graphId)) return false;
  const connection = await client.connection;
  return Boolean(await connection.pExpire(graphId, ttlSeconds * 1000, "XX"));
}

export type TutorialDemoGraphExpiry = "missing" | "persistent" | "expiring" | "not-graph";

// A demo name is not proof that a graph is a tutorial sample, so an expiry is only ever added to
// a graph this API creates and afterwards only renewed while it is still counting down.
// Other names are treated as persistent; an expiring non-graph key is identified separately.
export async function tutorialDemoGraphExpiry(client: ExpiryClient, graphId: string): Promise<TutorialDemoGraphExpiry> {
  if (!isTutorialDemoGraphName(graphId)) return "persistent";
  const ttl = Number(await (await client.connection).pTTL(graphId));
  if (ttl === -2) return "missing";
  // PTTL is 0 for the last millisecond, so only -1 means persistent. TYPE is not in the Read-Write ACL,
  // so a graph query distinguishes a graph from another key. FalkorDB 4.x and 6.x
  // report different wrong-type errors; an expired graph answers with an empty key.
  try {
    await client.selectGraph(graphId).roQuery("RETURN 1");
  } catch (error) {
    if (error instanceof ErrorReply && (/^WRONGTYPE/.test(error.message) || error.message === "Existing key has wrong Redis type")) return "not-graph";
    if (error instanceof ErrorReply && /empty key/.test(error.message)) return "missing";
    throw error;
  }
  return ttl === -1 ? "persistent" : "expiring";
}
