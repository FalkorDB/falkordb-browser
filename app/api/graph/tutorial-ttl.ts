import { isTutorialDemoGraphName } from "../../../lib/tutorialDemoGraphs.ts";

type ExpiringClient = { connection: Promise<{ pExpire(key: string, milliseconds: number): Promise<unknown> }> };

// Returns whether the graph exists and now expires. Only tutorial demo names can be
// given an expiry, so this can never schedule a user's own graph for deletion.
export async function expireTutorialDemoGraph(client: ExpiringClient, graphId: string, ttlSeconds: number): Promise<boolean> {
  if (!isTutorialDemoGraphName(graphId)) return false;
  return Boolean(await (await client.connection).pExpire(graphId, ttlSeconds * 1000));
}
