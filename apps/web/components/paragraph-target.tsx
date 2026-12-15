"use client";

import { useEffect } from "react";

import { readableBlocks } from "@/lib/ai/blocks";
import { scrollBehavior } from "@/lib/motion";

/** `#paragraph-3` names the fourth readable block: the same 0-based index as citations and the speech plan. */
function paragraphFromHash(): number | null {
  const match = /^#paragraph-(\d{1,6})$/.exec(window.location.hash);
  return match ? Number(match[1]) : null;
}

/**
 * Opens the article at a cited paragraph: scrolls it into view and marks it briefly. Library
 * answers link here as `/entries/<id>#paragraph-<index>`.
 */
export function ParagraphTarget() {
  useEffect(() => {
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (attempt = 0) => {
      const index = paragraphFromHash();
      if (index === null) return;
      const root = document.querySelector(".reader-article .article-content");
      const block = root ? readableBlocks(root)[index] : undefined;
      // The article's HTML is put in place by an effect too; wait a few frames for it.
      if (!block) {
        if (attempt < 30) frame = requestAnimationFrame(() => show(attempt + 1));
        return;
      }
      block.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
      block.classList.add("is-cited");
      clearTimeout(timer);
      timer = setTimeout(() => block.classList.remove("is-cited"), 4_000);
    };
    const onHashChange = () => show();
    show();
    window.addEventListener("hashchange", onHashChange);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);
  return null;
}
