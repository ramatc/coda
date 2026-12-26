"use client";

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
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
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
