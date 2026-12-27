import Link from "next/link";
import { cn } from "@coda/ui";

interface ArtistLinkProps {
  /** Artist id; without one the name renders as plain text. */
  id: string | null | undefined;
  name: string;
  className?: string;
}

/**
 * The one way an artist name links to `/artists/[id]`. Use it OUTSIDE any
 * album link (never nested inside another `<a>`). Payloads that do not carry
 * the artist id yet render the plain name, so callers can adopt it safely.
 */
export function ArtistLink({ id, name, className }: ArtistLinkProps) {
  if (!id) return <span className={className}>{name}</span>;
  return (
    <Link
      href={`/artists/${id}`}
      className={cn(
        "underline-offset-2 hover:text-coda hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        className,
      )}
    >
      {name}
    </Link>
  );
}
