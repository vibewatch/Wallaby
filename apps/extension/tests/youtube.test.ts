import { afterEach, describe, expect, it, vi } from "vitest";

import { captureVideo, videoPage, youtubeVideoId } from "../src/youtube";

const id = "dQw4w9WgXcQ";
const track = (languageCode: string, kind?: string) => ({ baseUrl: `/api/timedtext?v=${id}&lang=${languageCode}${kind ? "&kind=asr" : ""}`, languageCode, ...(kind ? { kind } : {}) });

function page(player: unknown, initial: unknown = undefined, languages = ["en-US"]) {
  vi.stubGlobal("document", { getElementById: (name: string) => (name === "movie_player" ? { getPlayerResponse: () => player } : null) });
  vi.stubGlobal("window", { ytInitialPlayerResponse: initial });
  vi.stubGlobal("navigator", { languages });
  vi.stubGlobal("location", { origin: "https://www.youtube.com", href: `https://www.youtube.com/watch?v=${id}` });
  const fetch = vi.fn(async () => new Response('{"events":[]}'));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("saving YouTube videos from the companion", () => {
  it("knows videos' pages", () => {
    expect(youtubeVideoId(`https://www.youtube.com/watch?v=${id}&list=x`)).toBe(id);
    expect(youtubeVideoId(`https://m.youtube.com/shorts/${id}`)).toBe(id);
    expect(youtubeVideoId("https://www.youtube.com/feed/subscriptions")).toBeNull();
    expect(youtubeVideoId(`https://example.com/watch?v=${id}`)).toBeNull();
  });

  it("reads the current video's captions in the browser's language, with the reader's session", async () => {
    const fetch = page({ videoDetails: { videoId: id, title: "Tides" }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [track("en", "asr"), track("de"), track("en")] } }, streamingData: { secret: true } }, undefined, ["de-DE", "en"]);
    const video = await captureVideo(id);
    expect(fetch).toHaveBeenCalledWith(new URL(`https://www.youtube.com/api/timedtext?v=${id}&lang=de&fmt=json3`), { credentials: "include" });
    expect(video?.captions).toEqual({ languageCode: "de", body: '{"events":[]}' });
    expect(video?.url, "the page it was read in, which the companion checks").toBe(`https://www.youtube.com/watch?v=${id}`);
    expect(JSON.parse(video!.player)).not.toHaveProperty("streamingData");
    expect(videoPage(video!)).toContain("var ytInitialPlayerResponse = ");
  });

  it("prefers people's captions in the language spoken, then speech recognition", async () => {
    const fetch = page({ videoDetails: { videoId: id }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [track("fr"), track("es", "asr"), track("es")] } } }, undefined, ["ja"]);
    await captureVideo(id);
    expect(String(fetch.mock.calls[0]?.at(0))).toContain("lang=es&fmt");
    expect(String(fetch.mock.calls[0]?.at(0))).not.toContain("kind=asr");
  });

  it("finds nothing when the page shows another video, as after navigating within YouTube", async () => {
    page({ videoDetails: { videoId: "aaaaaaaaaaa" } }, { videoDetails: { videoId: "bbbbbbbbbbb" } });
    expect(await captureVideo(id)).toBeNull();
  });

  it("sends the player data without captions when YouTube returns none", async () => {
    const fetch = page({ videoDetails: { videoId: id }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [track("en")] } } });
    fetch.mockResolvedValueOnce(new Response(""));
    const video = await captureVideo(id);
    expect(video?.captions).toBeNull();
    expect(videoPage(video!)).not.toContain("wallaby-youtube-captions");
  });
});
