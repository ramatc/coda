import {
  EXPLORATION_SLOTS_PER_PAGE,
  MAX_PER_ARTIST_PER_PAGE,
  RECO_PAGE_SIZE,
} from "./recommendations.constants.js";

/** What the arrangement needs to know about a recommendation. */
export interface Arrangeable {
  artistId: string;
  /** Whether it came from the exploration sample, not the popular pool. */
  explore: boolean;
}

/**
 * Orders score-ranked recommendations for display. Every page of
 * {@link RECO_PAGE_SIZE} holds at most {@link MAX_PER_ARTIST_PER_PAGE} albums
 * per artist and reserves {@link EXPLORATION_SLOTS_PER_PAGE} positions for
 * exploration picks. Both are preferences: when the remaining items cannot
 * honour them, the best-ranked one left fills the position, so nothing is
 * dropped below `limit`.
 *
 * Generation uses it to choose WHICH albums to keep, and the read path to order
 * them. The read path cannot rely on the stored order: albums the user has just
 * engaged with are filtered out there, which shifts every later position.
 *
 * @param ranked items sorted by score, strongest first
 */
export function arrangeRecommendations<T>(
  ranked: readonly T[],
  describe: (item: T) => Arrangeable,
  limit = ranked.length,
): T[] {
  const remaining = ranked.map((item) => ({ item, ...describe(item) }));
  const arranged: T[] = [];
  let perArtist = new Map<string, number>();

  while (arranged.length < limit && remaining.length > 0) {
    const position = arranged.length % RECO_PAGE_SIZE;
    if (position === 0) {
      perArtist = new Map();
    }
    const wantsExplore = isExplorationSlot(position);
    const underCap = (entry: Arrangeable) =>
      (perArtist.get(entry.artistId) ?? 0) < MAX_PER_ARTIST_PER_PAGE;

    const fitsSlot = (entry: Arrangeable) => entry.explore === wantsExplore;

    let index = remaining.findIndex(
      (entry) => fitsSlot(entry) && underCap(entry),
    );
    if (index === -1) {
      index = remaining.findIndex(underCap);
    }
    if (index === -1) {
      index = remaining.findIndex(fitsSlot);
    }
    const [picked] = remaining.splice(Math.max(index, 0), 1);
    if (!picked) {
      break;
    }
    perArtist.set(picked.artistId, (perArtist.get(picked.artistId) ?? 0) + 1);
    arranged.push(picked.item);
  }
  return arranged;
}

/** Spreads the exploration slots evenly: positions 5 and 10 of each ten. */
function isExplorationSlot(position: number): boolean {
  const every = RECO_PAGE_SIZE / EXPLORATION_SLOTS_PER_PAGE;
  return (position + 1) % every === 0;
}
