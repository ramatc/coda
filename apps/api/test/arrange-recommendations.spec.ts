import { describe, expect, it } from "vitest";
import {
  arrangeRecommendations,
  type Arrangeable,
} from "../src/recommendations/arrange-recommendations.js";

const identity = (item: Arrangeable) => item;

function regular(artistId: string): Arrangeable {
  return { artistId, explore: false };
}

function explore(artistId: string): Arrangeable {
  return { artistId, explore: true };
}

describe("arrangeRecommendations", () => {
  it("keeps at most two albums per artist in the top ten when others are available", () => {
    const ranked = [
      ...Array.from({ length: 6 }, () => regular("same")),
      ...Array.from({ length: 10 }, (_, i) => regular(`artist-${i}`)),
    ];

    const arranged = arrangeRecommendations(ranked, identity);

    const topTen = arranged.slice(0, 10);
    expect(topTen.filter((r) => r.artistId === "same")).toHaveLength(2);
    // Nothing is dropped: the surplus only moves down.
    expect(arranged).toHaveLength(ranked.length);
    expect(new Set(arranged).size).toBe(ranked.length);
  });

  it("falls back to rank order when there are not enough artists", () => {
    const ranked = Array.from({ length: 5 }, () => regular("same"));

    expect(arrangeRecommendations(ranked, identity)).toEqual(ranked);
  });

  it("reserves two of every ten positions for exploration picks", () => {
    const ranked = [
      ...Array.from({ length: 20 }, (_, i) => regular(`popular-${i}`)),
      ...Array.from({ length: 6 }, (_, i) => explore(`explore-${i}`)),
    ];

    const arranged = arrangeRecommendations(ranked, identity);

    expect(arranged.slice(0, 10).filter((r) => r.explore)).toHaveLength(2);
    expect(arranged.slice(10, 20).filter((r) => r.explore)).toHaveLength(2);
    expect(arranged[0]).toBe(ranked[0]);
  });

  it("keeps the exploration slots when the artist cap cannot be honoured", () => {
    const ranked = [
      ...Array.from({ length: 20 }, () => regular("same")),
      ...Array.from({ length: 5 }, () => explore("same")),
    ];

    const arranged = arrangeRecommendations(ranked, identity);

    expect(arranged.slice(0, 10).filter((r) => r.explore)).toHaveLength(2);
  });

  it("keeps rank order when there is nothing to explore or cap", () => {
    const ranked = Array.from({ length: 12 }, (_, i) => regular(`a-${i}`));

    expect(arrangeRecommendations(ranked, identity)).toEqual(ranked);
  });

  it("honours the limit", () => {
    const ranked = Array.from({ length: 12 }, (_, i) => regular(`a-${i}`));

    expect(arrangeRecommendations(ranked, identity, 5)).toHaveLength(5);
  });
});
