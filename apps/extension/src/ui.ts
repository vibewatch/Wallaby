export function element<T extends Element>(selector: string, type: new (...args: never[]) => T): T {
  const node = document.querySelector(selector);
  if (!(node instanceof type)) throw new Error(`Missing interface element: ${selector}`);
  return node;
}

/** Stroke icons drawn as inline SVG; extension pages load no remote images or fonts. */
const ICONS = {
  loading: ["M21 12a9 9 0 1 1-6.22-8.56"],
  info: ["M12 16v-4", "M12 8h.01", "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z"],
  success: ["M22 11.08V12a10 10 0 1 1-5.93-9.14", "M22 4 12 14.01l-3-3"],
  saved: ["m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z", "m9 10 2 2 4-4"],
  warning: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z", "M12 9v4", "M12 17h.01"],
  error: ["M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z", "m15 9-6 6", "m9 9 6 6"],
  close: ["M18 6 6 18", "m6 6 12 12"],
} as const;

export type Tone = "loading" | "info" | "success" | "saved" | "warning" | "error";

export function icon(name: keyof typeof ICONS, className = "icon"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  for (const d of ICONS[name]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/**
 * Shows a status line with an icon for its tone. Errors are announced as
 * alerts; everything else politely.
 */
export function showStatus(message: string, tone: Tone | boolean = "info") {
  const kind: Tone = tone === true ? "error" : tone === false ? "info" : tone;
  const status = element("#status", HTMLElement);
  const text = document.createElement("span");
  text.className = "status-text";
  text.textContent = message;
  status.replaceChildren(...(message ? [icon(kind, `icon status-icon${kind === "loading" ? " spin" : ""}`), text] : []));
  status.dataset.tone = kind;
  status.classList.toggle("error", kind === "error");
  status.setAttribute("role", kind === "error" ? "alert" : "status");
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

/** The popup's line about saves waiting for the instance, and queued saves it refused. */
export function waitingText(pending = 0, failed: { title: string; message: string }[] = []): string {
  return [
    ...(pending ? [`${pending} ${pending === 1 ? "page" : "pages"} waiting to be saved.`] : []),
    ...failed.slice(0, 3).map(({ title, message }) => `Couldn't save “${title}”: ${message}`),
  ].join(" ");
}
