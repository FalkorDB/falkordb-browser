type ObserverLike = { observe(target: Node, options: MutationObserverInit): void; disconnect(): void };

/**
 * Calls `onMet` once `condition` holds: right away, or on the first DOM
 * mutation under `root` that makes it true. Returns a disposer that stops waiting.
 */
export function whenConditionMet(
  root: Node,
  condition: () => boolean,
  onMet: () => void,
  createObserver: (callback: () => void) => ObserverLike = callback => new MutationObserver(callback),
): () => void {
  if (condition()) {
    onMet();
    return () => { };
  }
  const observer = createObserver(() => {
    if (!condition()) return;
    observer.disconnect();
    onMet();
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
