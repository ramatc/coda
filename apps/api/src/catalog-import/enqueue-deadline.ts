/** How long a request waits for an enqueue before giving up on it. */
export const ENQUEUE_DEADLINE_MS = 1000;

/**
 * Bounds how long a caller on an HTTP request path waits for an enqueue. BullMQ
 * waits for the connection's `ready` event with no limit before it sends any
 * command, so while Redis is unreachable the enqueue would otherwise stay
 * pending, and the request with it.
 *
 * Only the WAIT is abandoned. The enqueue itself stays pending and still lands
 * if Redis comes back while the process is alive, so a rejection here means
 * "not confirmed", not "never enqueued". That is safe because every producer
 * uses deterministic job ids.
 */
export async function withEnqueueDeadline<T>(enqueue: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(`Redis did not respond within ${ENQUEUE_DEADLINE_MS} ms`),
        ),
      ENQUEUE_DEADLINE_MS,
    );
  });
  try {
    return await Promise.race([enqueue, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
