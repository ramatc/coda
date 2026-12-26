import {
  recommendationsResponseSchema,
  type RecommendationAlbum,
  type RecommendationItem,
  type RecommendationReason,
  type RecommendationsStatus,
} from "@coda/types";
import { getApiBaseUrl } from "./api-client";

export type {
  RecommendationAlbum,
  RecommendationReason,
  RecommendationsStatus,
};

/** One surfaced recommendation (the shared `RecommendationItem` contract). */
export type Recommendation = RecommendationItem;

/**
 * What `/home` gets back: either the list with the API's explanation of it, or
 * an explicit error. Kept apart on purpose — collapsing a failure into an empty
 * list would show "rate more albums" to a user whose real problem is a server
 * or network error.
 */
export type RecommendationsResult =
  | { kind: "loaded"; status: RecommendationsStatus; items: Recommendation[] }
  | { kind: "error" };

const LOAD_ERROR: RecommendationsResult = { kind: "error" };

/**
 * Fetches the viewer's recommendations for `/home`, server-side, with their
 * Clerk token. Never throws during render: a network failure, a non-OK
 * response or a body that does not match the contract all resolve to
 * `{ kind: "error" }`, which the island renders as a retryable error.
 */
export async function fetchRecommendations(
  token: string | null,
): Promise<RecommendationsResult> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/recommendations`, {
      headers: { Authorization: `Bearer ${token ?? ""}` },
      cache: "no-store",
    });
    if (!response.ok) {
      return LOAD_ERROR;
    }
    const parsed = recommendationsResponseSchema.safeParse(
      await response.json(),
    );
    return parsed.success ? { kind: "loaded", ...parsed.data } : LOAD_ERROR;
  } catch {
    return LOAD_ERROR;
  }
}

/**
 * Dismisses a recommendation from the client (the dismiss button island). Throws
 * on a non-OK response so the island can surface an error and NOT optimistically
 * remove the card. `POST /recommendations/:id/dismiss` is idempotent server-side
 * (re-dismissing an already-dismissed row is a no-op success).
 */
export async function dismissRecommendation(
  token: string | null,
  id: string,
): Promise<void> {
  const response = await fetch(
    `${getApiBaseUrl()}/recommendations/${encodeURIComponent(id)}/dismiss`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token ?? ""}` },
    },
  );
  if (!response.ok) {
    throw new Error("Could not dismiss this recommendation.");
  }
}
