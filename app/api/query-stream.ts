import { ErrorReply } from "@redis/client";
import {
  TutorialDemoGraphLockConflictError,
  TutorialDemoGraphLockUnavailableError,
  tutorialDemoGraphLockConflictMessage,
} from "./graph/tutorial-demo-graph-lock.ts";

export class QueryInputError extends Error {}

function queryErrorStatus(error: unknown): number {
  if (error instanceof QueryInputError) return 400;
  if (error instanceof TutorialDemoGraphLockConflictError) return 409;
  if (error instanceof TutorialDemoGraphLockUnavailableError) return 503;
  if (error instanceof ErrorReply && !/^(?:OOM|LOADING|MASTERDOWN|CLUSTERDOWN|TRYAGAIN|READONLY|MISCONF|NOREPLICAS)\b/.test(error.message)) return 400;
  return 500;
}

function queryErrorMessage(error: unknown, status: number): string {
  if (error instanceof TutorialDemoGraphLockConflictError) {
    return tutorialDemoGraphLockConflictMessage(error);
  }
  if (error instanceof TutorialDemoGraphLockUnavailableError) {
    return "Tutorial graph operations are temporarily unavailable";
  }
  return status === 400 && error instanceof Error ? error.message : "Internal server error";
}

export function queryStream(
  signal: AbortSignal,
  execute: () => Promise<unknown>,
  headers: HeadersInit,
  releaseBeforeExecution?: () => Promise<void>,
): Response {
  const encoder = new TextEncoder();
  let stopped = false;
  let executionStarted = false;
  let cleanupStarted = false;
  let stop!: () => void;
  const cleanupBeforeExecution = async () => {
    if (executionStarted || cleanupStarted) return;
    cleanupStarted = true;
    try {
      await releaseBeforeExecution?.();
    } catch (error) {
      console.error("Could not release tutorial graph lock before query execution:", error);
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      stop = () => {
        if (stopped) return;
        stopped = true;
        signal.removeEventListener("abort", stop);
        controller.close();
      };
      if (signal.aborted) {
        stop();
        await cleanupBeforeExecution();
        return;
      }
      signal.addEventListener("abort", stop, { once: true });
      executionStarted = true;
      try {
        const result = await execute();
        if (!stopped) {
          controller.enqueue(encoder.encode(`event: result\ndata: ${JSON.stringify(result ?? {})}\n\n`));
        }
      } catch (error) {
        if (!stopped) {
          console.error("Graph query failed:", error);
          const status = queryErrorStatus(error);
          controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({
            message: queryErrorMessage(error, status),
            status,
          })}\n\n`));
        }
      } finally {
        stop();
      }
    },
    cancel() {
      stopped = true;
      signal.removeEventListener("abort", stop);
      return cleanupBeforeExecution();
    },
  });
  return new Response(stream, { headers });
}

export async function queryStreamError(response: Response, headers: HeadersInit): Promise<Response> {
  let payload: { message?: string; code?: string };
  try {
    payload = await response.clone().json();
  } catch (error) {
    console.warn("Could not parse query authentication response:", error);
    payload = { message: await response.text() || "Unauthorized" };
  }
  return new Response(`event: error\ndata: ${JSON.stringify({ ...payload, status: response.status })}\n\n`, { headers });
}
