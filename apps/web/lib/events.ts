import { MAX_PRODUCT_EVENTS_PER_REQUEST, type ProductEvent } from "@coda/types";
import { getApiBaseUrl } from "./api-client";

export type { ProductEvent, ProductEventType } from "@coda/types";

/**
 * Sends discovery analytics to `POST /events`, best-effort: it never throws
 * and never blocks the action it describes, so a failed or slow analytics
 * call can't break saving, logging or dismissing. `keepalive` lets an event
 * fired right before a navigation (opening an album) still be delivered.
 * Batches over the API's per-request cap are split. Deduplication (one per
 * user, type, album and day) happens server-side, so callers may resend.
 */
export async function trackEvents(
  token: string | null,
  events: ProductEvent[],
): Promise<void> {
  const batches: ProductEvent[][] = [];
  for (let i = 0; i < events.length; i += MAX_PRODUCT_EVENTS_PER_REQUEST) {
    batches.push(events.slice(i, i + MAX_PRODUCT_EVENTS_PER_REQUEST));
  }
  await Promise.all(
    batches.map(async (batch) => {
      try {
        await fetch(`${getApiBaseUrl()}/events`, {
          method: "POST",
          keepalive: true,
          headers: {
            Authorization: `Bearer ${token ?? ""}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ events: batch }),
        });
      } catch {
        // Analytics is never worth surfacing to the user.
      }
    }),
  );
}
