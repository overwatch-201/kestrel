import React from "react";
import { cn } from "@/lib/utils";

/**
 * Geometric two-facet Kestrel wing mark — soaring origami falcon silhouette
 * with crisp optical legibility from 14px toolbar scale up to 128px app icon.
 */
export function KestrelMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn("h-4 w-4", className)}
    >
      {/* Upper swept primary wing */}
      <path d="M3.5 6.75L20.5 3.75L13.25 12.75L3.5 6.75Z" fill="currentColor" />
      {/* Lower tail & pinion facet */}
      <path
        d="M6.25 10.2L13.25 12.75L9.25 20.5L6.25 10.2Z"
        fill="currentColor"
        fillOpacity="0.58"
      />
    </svg>
  );
}
