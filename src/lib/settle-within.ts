/** Outcome of waiting for a promise only until a deadline. */
export type Settled<T> = { done: true; value: T } | { done: false };

/**
 * Waits for `task` at most `ms` milliseconds. The task is not cancelled: it
 * keeps running after the caller stops waiting. `task` must not reject.
 */
export function settleWithin<T>(task: Promise<T>, ms: number): Promise<Settled<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ done: false }), ms);
    void task.then((value) => {
      clearTimeout(timer);
      resolve({ done: true, value });
    });
  });
}
