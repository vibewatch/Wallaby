/**
 * YouTube videos saved as their transcript: the watch page's player data lists the caption
 * tracks; the chosen track is fetched as JSON and merged into paragraphs, each after a link to
 * its moment in the video. Only the public watch page and its caption URL are requested.
 */

const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;
const youtubeHosts = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);

/** The video a YouTube link points to: watch, shorts, live, and embed links, and youtu.be. */
export function youtubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  let id: string | null = null;
  if (host === "youtu.be" || host === "www.youtu.be") {
    id = url.pathname.split("/")[1] ?? null;
  } else if (youtubeHosts.has(host) || host === "www.youtube-nocookie.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else {
      const [, section, value] = url.pathname.split("/");
      if (section === "shorts" || section === "live" || section === "embed" || section === "v") id = value ?? null;
    }
  }
  return id && videoIdPattern.test(id) ? id : null;
}

export function watchUrl(id: string, seconds?: number): string {
  return `https://www.youtube.com/watch?v=${id}${seconds ? `&t=${Math.floor(seconds)}s` : ""}`;
}

export interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  /** "asr" for captions made by speech recognition. */
  kind?: string;
  name?: string;
}

export interface VideoDetails {
  id: string;
  title: string | null;
  author: string | null;
  description: string;
  seconds: number | null;
  thumbnail: string | null;
  publishedAt: string | null;
  tracks: CaptionTrack[];
  /** Set when YouTube hid the page from the server (its bot check), so only oEmbed's details are known. */
  hidden?: boolean;
}

/** The JSON object assigned to `name` in a script of the page, read with its strings and nesting. */
export function assignedJson(html: string, name: string): unknown {
  const pattern = new RegExp(`(?:var\\s+|window\\[["']|\\b)${name}(?:["']\\])?\\s*=\\s*\\{`, "g");
  for (const match of html.matchAll(pattern)) {
    const start = match.index + match[0].length - 1;
    const end = objectEnd(html, start);
    if (end < 0) continue;
    try {
      return JSON.parse(html.slice(start, end + 1));
    } catch {
      // Not plain JSON; try the next assignment.
    }
  }
  return null;
}

function objectEnd(text: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"') quote = char;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return index;
  }
  return -1;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const text = (value: unknown): string | null => {
  if (typeof value === "string") return value;
  const runs = object(value).runs;
  if (Array.isArray(runs)) return runs.map((run) => String(object(run).text ?? "")).join("");
  const simple = object(value).simpleText;
  return typeof simple === "string" ? simple : null;
};

/** The video's details and caption tracks, from the watch page's `ytInitialPlayerResponse`. */
export function videoDetails(html: string, id: string): VideoDetails | null {
  const player = object(assignedJson(html, "ytInitialPlayerResponse"));
  const details = object(player.videoDetails);
  if (details.videoId !== id) return null;
  const microformat = object(object(player.microformat).playerMicroformatRenderer);
  const thumbnails = object(details.thumbnail).thumbnails;
  const largest = Array.isArray(thumbnails) ? thumbnails.map(object).sort((a, b) => Number(b.width ?? 0) - Number(a.width ?? 0))[0] : undefined;
  const renderer = object(object(player.captions).playerCaptionsTracklistRenderer);
  const tracks = (Array.isArray(renderer.captionTracks) ? renderer.captionTracks : []).map(object).flatMap((track): CaptionTrack[] => {
    const baseUrl = track.baseUrl;
    const languageCode = track.languageCode;
    if (typeof baseUrl !== "string" || typeof languageCode !== "string") return [];
    return [{ baseUrl, languageCode, kind: typeof track.kind === "string" ? track.kind : undefined, name: text(track.name) ?? undefined }];
  });
  const seconds = Number(details.lengthSeconds);
  const published = microformat.publishDate ?? microformat.uploadDate;
  return {
    id,
    title: typeof details.title === "string" ? details.title : null,
    author: typeof details.author === "string" ? details.author : null,
    description: typeof details.shortDescription === "string" ? details.shortDescription : "",
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null,
    thumbnail: typeof largest?.url === "string" ? largest.url : null,
    publishedAt: typeof published === "string" ? published : null,
    tracks,
  };
}

/** What oEmbed tells about a video when its page is hidden: the title, channel, and thumbnail. */
export function oembedDetails(body: string, id: string): VideoDetails | null {
  let data: Json;
  try {
    data = object(JSON.parse(body));
  } catch {
    return null;
  }
  if (typeof data.title !== "string") return null;
  return {
    id,
    title: data.title,
    author: typeof data.author_name === "string" ? data.author_name : null,
    description: "",
    seconds: null,
    thumbnail: typeof data.thumbnail_url === "string" ? data.thumbnail_url : null,
    publishedAt: null,
    tracks: [],
    hidden: true,
  };
}

export function oembedUrl(id: string): URL {
  const url = new URL("https://www.youtube.com/oembed");
  url.searchParams.set("url", watchUrl(id));
  url.searchParams.set("format", "json");
  return url;
}

/**
 * The browser companion saves a video with the captions it fetched in the reader's browser, in a
 * `<script type="application/json" id="wallaby-youtube-captions">` holding `{ languageCode, kind,
 * body }`, where `body` is the track as YouTube sent it.
 */
export function suppliedCaptions(html: string): { track: CaptionTrack; body: string } | null {
  const match = /<script\b[^>]*\bid="wallaby-youtube-captions"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match) return null;
  try {
    const data = object(JSON.parse(match[1]));
    if (typeof data.languageCode !== "string" || typeof data.body !== "string") return null;
    return { track: { baseUrl: "", languageCode: data.languageCode, kind: data.kind === "asr" ? "asr" : undefined }, body: data.body };
  } catch {
    return null;
  }
}

const primary = (code: string) => code.toLowerCase().split(/[-_]/)[0];

/**
 * The track to save: one written by people in a language the reader prefers, else people's
 * captions in the language spoken (the speech-recognition track's), else the speech-recognition
 * track, else any track written by people.
 */
export function chooseTrack(tracks: CaptionTrack[], preferred: string[] = []): CaptionTrack | null {
  const written = tracks.filter((track) => track.kind !== "asr");
  const recognized = tracks.find((track) => track.kind === "asr");
  for (const language of preferred.map(primary)) {
    const match = written.find((track) => primary(track.languageCode) === language);
    if (match) return match;
  }
  if (recognized) return written.find((track) => primary(track.languageCode) === primary(recognized.languageCode)) ?? recognized;
  return written[0] ?? null;
}

/** The URL of a track as JSON (`json3`), whatever format its base URL asks for. */
export function trackJsonUrl(track: CaptionTrack): URL {
  const url = new URL(track.baseUrl, "https://www.youtube.com");
  url.searchParams.set("fmt", "json3");
  return url;
}

export interface Cue {
  /** Milliseconds from the start. */
  start: number;
  end: number;
  text: string;
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " " };
const decode = (value: string) => value.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (whole, name: string) => {
  if (name.startsWith("#x") || name.startsWith("#X")) return String.fromCodePoint(parseInt(name.slice(2), 16));
  if (name.startsWith("#") && name !== "#39") return String.fromCodePoint(Number(name.slice(1)));
  return entities[name.toLowerCase()] ?? whole;
});
const clean = (value: string) => decode(value.replace(/<[^>]*>/g, "")).replace(/\[(?:music|applause|laughter|音乐|掌声|笑声)\]/gi, "").replace(/\s+/g, " ").trim();

/** The cues of a caption track, from its JSON (`json3`) or XML (`srv1`, `srv3`) form. */
export function parseCaptions(body: string): Cue[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{")) {
    const events = object(JSON.parse(trimmed)).events;
    if (!Array.isArray(events)) return [];
    return events.map(object).flatMap((event): Cue[] => {
      const segments = event.segs;
      if (!Array.isArray(segments)) return [];
      const words = clean(segments.map((segment) => String(object(segment).utf8 ?? "")).join(""));
      const start = Number(event.tStartMs ?? 0);
      return words ? [{ start, end: start + Number(event.dDurationMs ?? 0), text: words }] : [];
    });
  }
  const cues: Cue[] = [];
  for (const match of trimmed.matchAll(/<(text|p)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const attributes = match[2];
    const value = (name: string) => Number(new RegExp(`\\b${name}="([\\d.]+)"`).exec(attributes)?.[1] ?? NaN);
    const seconds = match[1] === "text";
    const start = seconds ? value("start") * 1000 : value("t");
    const duration = seconds ? value("dur") * 1000 : value("d");
    // The XML forms escape the caption's own entities again (`&amp;#39;`).
    const words = clean(decode(match[3]));
    if (words && Number.isFinite(start)) cues.push({ start, end: start + (Number.isFinite(duration) ? duration : 0), text: words });
  }
  return cues;
}

export interface TranscriptParagraph {
  /** Seconds from the start. */
  start: number;
  text: string;
}

const sentenceEnd = /[.!?。！？…]["”’)]?$/;

/**
 * Cues merged into paragraphs: a paragraph ends at the end of a sentence once it is long enough
 * or the speaker pauses, at any long pause, and in any case before it grows too long (speech
 * recognition rarely punctuates).
 */
export function transcriptParagraphs(cues: Cue[]): TranscriptParagraph[] {
  const paragraphs: TranscriptParagraph[] = [];
  let current: { start: number; words: string[]; length: number } | null = null;
  let previousEnd = 0;
  for (const cue of cues) {
    if (current) {
      const pause = cue.start - previousEnd;
      const last = current.words[current.words.length - 1];
      const ended = sentenceEnd.test(last);
      if ((ended && (current.length >= 400 || pause >= 1500)) || pause >= 4000 || current.length >= 900) {
        paragraphs.push({ start: Math.floor(current.start / 1000), text: current.words.join(" ") });
        current = null;
      }
    }
    if (!current) current = { start: cue.start, words: [], length: 0 };
    current.words.push(cue.text);
    current.length += cue.text.length + 1;
    previousEnd = Math.max(previousEnd, cue.end || cue.start);
  }
  if (current) paragraphs.push({ start: Math.floor(current.start / 1000), text: current.words.join(" ") });
  return paragraphs;
}

export function clockTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(Math.floor(seconds % 60)).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The saved page: a link to the video, then each paragraph after a link to its moment. The links
 * and notes sit outside the paragraphs, so they are neither read aloud nor part of a highlight.
 * Without a transcript it says why, with the video's description.
 */
export function videoHtml(video: VideoDetails, paragraphs: TranscriptParagraph[], track: CaptionTrack | null): string {
  const parts = [`<div class="video-link"><a href="${escapeHtml(watchUrl(video.id))}">Watch on YouTube${video.seconds ? ` (${clockTime(video.seconds)})` : ""}</a></div>`];
  if (paragraphs.length) {
    if (track?.kind === "asr") parts.push("<div class=\"transcript-note\"><em>This transcript was made by YouTube’s speech recognition and may contain mistakes.</em></div>");
    for (const paragraph of paragraphs) {
      parts.push(`<div class="transcript-time"><a href="${escapeHtml(watchUrl(video.id, paragraph.start))}">${clockTime(paragraph.start)}</a></div>`);
      parts.push(`<p>${escapeHtml(paragraph.text)}</p>`);
    }
  } else {
    parts.push(video.hidden
      ? "<p><em>YouTube didn’t let this server read the video’s page, so its transcript couldn’t be saved. Save it with the browser companion, from the video’s page, to include the transcript.</em></p>"
      : track
        ? "<p><em>YouTube didn’t send this video’s captions, so there is no transcript to read. Try reloading the article later.</em></p>"
        : "<p><em>This video has no captions, so there is no transcript to read.</em></p>");
    for (const block of video.description.split(/\n{2,}/).map((value) => value.trim()).filter(Boolean)) {
      parts.push(`<p>${escapeHtml(block).replace(/\n/g, "<br>")}</p>`);
    }
  }
  return parts.join("\n");
}
