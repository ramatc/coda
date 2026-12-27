"use client";

import { useEffect, useRef } from "react";
import { buttonVariants, RatingScale } from "@coda/ui";

interface RateAfterListenProps {
  /** Disables both controls while the rating request is in flight. */
  pending: boolean;
  onRate: (score: number) => void;
  onSkip: () => void;
}

/**
 * The optional rating offered right after logging a listen from `/home`, like
 * a diary entry: the listen is already recorded, so rating is a bonus and Skip
 * simply closes the prompt. Shared by the recommendation cards and the queue.
 */
export function RateAfterListen({
  pending,
  onRate,
  onSkip,
}: RateAfterListenProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  // The Listened button this prompt replaces is gone, which would drop focus
  // to <body>: move it to the scale's focusable step so keyboard users stay
  // on the card and can rate (or Tab to Skip) right away.
  useEffect(() => {
    containerRef.current
      ?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')
      ?.focus();
  }, []);

  return (
    <div
      ref={containerRef}
      className="flex flex-wrap items-center gap-2 text-sm"
    >
      <span className="opacity-70">Logged. Rate it?</span>
      <RatingScale
        value={null}
        variant="personal"
        interactive
        disabled={pending}
        onChange={onRate}
      />
      <button
        type="button"
        onClick={onSkip}
        disabled={pending}
        className={buttonVariants({ variant: "tertiary", size: "sm" })}
      >
        Skip
      </button>
    </div>
  );
}
