"use client";

import NextLink from "next/link";
import { useState, type ComponentProps } from "react";

/**
 * Next's `<Link>`, prefetching only once the reader shows intent (pointing at, touching, or
 * focusing it) rather than as soon as it scrolls into view. Wallaby's pages are all rendered per
 * request, so a viewport prefetch is a server render per visible link: a library page of cards
 * would otherwise make dozens of requests that are mostly never used, costing battery, data, and
 * server time. Pass `prefetch` to choose otherwise.
 */
export default function Link({ prefetch, onMouseEnter, onTouchStart, onFocus, ...props }: ComponentProps<typeof NextLink>) {
  const [intent, setIntent] = useState(false);
  return (
    <NextLink
      {...props}
      prefetch={prefetch !== undefined ? prefetch : intent ? null : false}
      onMouseEnter={(event) => { setIntent(true); onMouseEnter?.(event); }}
      onTouchStart={(event) => { setIntent(true); onTouchStart?.(event); }}
      onFocus={(event) => { setIntent(true); onFocus?.(event); }}
    />
  );
}
