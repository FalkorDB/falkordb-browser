import { isTutorialDemoGraphName } from "../../../lib/tutorialDemoGraphs.ts";

type ExpireClient = { connection: Promise<{ pExpire(key: string, milliseconds: number): Promise<unknown> }> };
type TtlClient = { connection: Promise<{ pTTL(key: string): Promise<unknown> }> };

// Returns whether the graph exists and now expires. Only tutorial demo names can be
// given an expiry, so this can never schedule a user's own graph for deletion.
export async function expireTutorialDemoGraph(client: ExpireClient, graphId: string, ttlSeconds: number): Promise<boolean> {
  if (!isTutorialDemoGraphName(graphId)) return false;
  return Boolean(await (await client.connection).pExpire(graphId, ttlSeconds * 1000));
}

export type TutorialDemoGraphExpiry = "missing" | "persistent" | "expiring";

// A demo name is not proof that a graph is a tutorial sample, so an expiry is only ever added to
// a graph this API creates and afterwards only renewed while it is still counting down.
// Every other name is "persistent" and is never asked about.
export async function tutorialDemoGraphExpiry(client: TtlClient, graphId: string): Promise<TutorialDemoGraphExpiry> {
  if (!isTutorialDemoGraphName(graphId)) return "persistent";
  const ttl = Number(await (await client.connection).pTTL(graphId));
  if (ttl === -2) return "missing";
  return ttl > 0 ? "expiring" : "persistent";
}
