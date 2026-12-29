import { circleResponseSchema, type CircleItem } from "@coda/types";
import { getApiBaseUrl } from "./api-client";

export type { CircleItem };

/**
 * Fetches From Your Circle for `/home`, server-side. Never throws: the section
 * is optional, so any failure resolves to an empty list and hides it.
 */
export async function fetchCircle(token: string | null): Promise<CircleItem[]> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/recommendations/circle`, {
      headers: { Authorization: `Bearer ${token ?? ""}` },
      cache: "no-store",
    });
    if (!response.ok) {
      return [];
    }
    const parsed = circleResponseSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.items : [];
  } catch {
    return [];
  }
}
