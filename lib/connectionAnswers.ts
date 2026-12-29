/**
 * Decides which answers about the shown connection may be displayed, when the same
 * questions are asked again and again and can be answered out of order.
 */
export function createConnectionAnswers() {
  let connection: string | null = null;
  let latestRequest = 0;
  // Older requests are from before the last connection change.
  let firstRequest = 1;
  // The newest request shown per question.
  const shown = new Map<string, number>();

  return {
    /** Sets the shown connection. True if earlier answers no longer apply to it. */
    connect(connectionId: string | null): boolean {
      if (connectionId !== null && connectionId === connection) return false;
      connection = connectionId;
      firstRequest = latestRequest + 1;
      return true;
    },
    /**
     * Starts a request, or returns null while a switch is running: requests then go
     * to `pinnedId`, its target, but the shown connection stays if it is refused.
     */
    start(pinnedId: string | null) {
      if (pinnedId !== null && pinnedId !== connection) return null;
      latestRequest += 1;
      const request = latestRequest;
      const isCurrent = () => request >= firstRequest;
      return {
        isCurrent,
        /** Whether to show this request's answer to `question`; a newer one shown wins. */
        accept(question: string): boolean {
          if (!isCurrent() || request < (shown.get(question) ?? 0)) return false;
          shown.set(question, request);
          return true;
        },
      };
    },
  };
}
