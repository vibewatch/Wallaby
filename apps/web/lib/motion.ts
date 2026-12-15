/**
 * The scroll behaviour for script-driven scrolling: smooth, unless the reader asked the system to
 * reduce motion (WCAG 2.3.3), when the jump is instant. CSS's own `scroll-behavior` is switched off
 * for them in globals.css, but `behavior: "smooth"` passed to a scroll call would override that.
 */
export function scrollBehavior(): ScrollBehavior {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "smooth";
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}
