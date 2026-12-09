import { isTutorialDemoGraphName } from "../../../lib/tutorialDemoGraphs.ts";

type ExpireClient = { connection: Promise<{ pExpire(key: string, milliseconds: number): Promise<unknown> }> };
type TtlClient = { connection: Promise<{ pTTL(key: string): Promise<unknown> }> };

// Returns whether the graph exists and now expires. Only tutorial demo names can be
// given an expiry, so this can never schedule a user's own graph for deletion.
export async function expireTutorialDemoGraph(client: ExpireClient, graphId: string, ttlSeconds: number): Promise<boolean> {
  if (!isTutorialDemoGraphName(graphId)) return false;
  return Boolean(await (await client.connection).pExpire(graphId, ttlSeconds * 1000));
}

// A rename keeps the key's expiry, so a demo graph still counting down must not be
// renamed into a user's graph that would then vanish.
export async function isExpiringTutorialDemoGraph(client: TtlClient, graphId: string): Promise<boolean> {
  if (!isTutorialDemoGraphName(graphId)) return false;
  return Number(await (await client.connection).pTTL(graphId)) > 0;
}
