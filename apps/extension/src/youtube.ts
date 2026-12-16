/**
 * Saving a YouTube video with its transcript. YouTube often hides videos' pages and captions from
 * servers behind a bot check, so the companion reads them in the reader's own tab and sends them
 * with the save; the instance builds the transcript from them as it would from the page.
 */

const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;

/** The video a YouTube page shows: watch, shorts, and live pages. */
export function youtubeVideoId(value: string): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (!["www.youtube.com", "youtube.com", "m.youtube.com"].includes(url.hostname)) return null;
  const [, section, path] = url.pathname.split("/");
  const id = url.pathname === "/watch" ? url.searchParams.get("v") : ["shorts", "live"].includes(section) ? path : null;
  return id && videoIdPattern.test(id) ? id : null;
}

export interface CapturedVideo {
  /** The page the data was read in, so the companion can check the tab still shows the video asked for. */
  url: string;
  /** The player data's parts the instance reads, as JSON. */
  player: string;
  captions: { languageCode: string; kind?: string; body: string } | null;
}

/**
 * Runs in the page (the main world, so it sees YouTube's player): the current video's player
 * data, and the captions people wrote in one of the browser's languages, else in the language
 * spoken, else the speech-recognition captions. It must not use anything outside itself, since
 * the browser runs only its source in the page.
 */
export async function captureVideo(id: string): Promise<CapturedVideo | null> {
  type Track = { baseUrl?: string; languageCode?: string; kind?: string };
  type Player = { videoDetails?: { videoId?: string }; captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: Track[] } }; microformat?: unknown; playabilityStatus?: unknown };
  const live = (document.getElementById("movie_player") as unknown as { getPlayerResponse?: () => Player } | null)?.getPlayerResponse?.();
  const initial = (window as unknown as { ytInitialPlayerResponse?: Player }).ytInitialPlayerResponse;
  const player = [live, initial].find((candidate) => candidate?.videoDetails?.videoId === id);
  if (!player) return null;
  const primary = (code: string) => code.toLowerCase().split(/[-_]/)[0];
  const tracks = (player.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []).filter((track) => typeof track.baseUrl === "string" && typeof track.languageCode === "string");
  const written = tracks.filter((track) => track.kind !== "asr");
  const recognized = tracks.find((track) => track.kind === "asr");
  const track = navigator.languages.map(primary).map((language) => written.find((candidate) => primary(candidate.languageCode!) === language)).find(Boolean) ??
    (recognized ? written.find((candidate) => primary(candidate.languageCode!) === primary(recognized.languageCode!)) ?? recognized : written[0]);
  let captions: CapturedVideo["captions"] = null;
  if (track) {
    try {
      const url = new URL(track.baseUrl!, location.origin);
      if (url.protocol === "https:" && (url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com"))) {
        url.searchParams.set("fmt", "json3");
        const response = await fetch(url, { credentials: "include" });
        const body = response.ok ? await response.text() : "";
        if (body.trim()) captions = { languageCode: track.languageCode!, ...(track.kind ? { kind: track.kind } : {}), body };
      }
    } catch {
      // The instance says the captions could not be read.
    }
  }
  const { videoDetails, captions: list, microformat, playabilityStatus } = player;
  return { url: location.href, player: JSON.stringify({ videoDetails, captions: list, microformat, playabilityStatus }), captions };
}

/** Player data larger than this isn't a real video's; it is left out and the instance reads the video itself. */
export const PLAYER_LIMIT = 1_000_000;
/** Captions larger than this are left out; with the player data, a save stays under the instance's 5 MB. */
export const CAPTIONS_LIMIT = 4_000_000;

/**
 * What `captureVideo` returned, as far as it can be trusted: the page runs in the same world, so the
 * shape is checked and the sizes capped. Captions too large are dropped; player data too large, or
 * not a string, drops everything.
 */
export function checkedVideo(value: unknown): CapturedVideo | null {
  if (!value || typeof value !== "object") return null;
  const { url, player, captions } = value as Record<string, unknown>;
  if (typeof url !== "string" || typeof player !== "string" || player.length > PLAYER_LIMIT) return null;
  const track = captions && typeof captions === "object" ? captions as Record<string, unknown> : null;
  const usable = track && typeof track.languageCode === "string" && typeof track.body === "string" && track.body.length <= CAPTIONS_LIMIT &&
    (track.kind === undefined || typeof track.kind === "string");
  return {
    url, player,
    captions: usable ? { languageCode: track.languageCode as string, ...(track.kind ? { kind: track.kind as string } : {}), body: track.body as string } : null,
  };
}

/** What the companion sends as the page: the player data and captions, as the instance reads them. */
export function videoPage(video: CapturedVideo): string {
  // In a script element, `<` would let the JSON close it early.
  const script = (value: string) => value.replace(/</g, "\\u003c");
  return `<html><body><script>var ytInitialPlayerResponse = ${script(video.player)};</script>` +
    (video.captions ? `<script type="application/json" id="wallaby-youtube-captions">${script(JSON.stringify(video.captions))}</script>` : "") +
    "</body></html>";
}
