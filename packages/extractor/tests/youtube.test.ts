import { describe, expect, it } from "vitest";

import { Extractor, type Fetcher, type FetchResult } from "../src";
import { chooseTrack, parseCaptions, suppliedCaptions, transcriptParagraphs, videoDetails, videoHtml, youtubeVideoId } from "../src/youtube";

const id = "dQw4w9WgXcQ";

/** A watch page as YouTube serves it: the player data assigned in a script, among others. */
function watchPage(tracks: object[], status = "OK"): string {
  const player = {
    responseContext: {},
    playabilityStatus: { status },
    captions: tracks.length ? { playerCaptionsTracklistRenderer: { captionTracks: tracks, audioTracks: [{ captionTrackIndices: [0] }] } } : undefined,
    videoDetails: {
      videoId: id,
      title: "How tides work, explained",
      lengthSeconds: "754",
      author: "Ocean Channel",
      shortDescription: "Why there are two tides a day.\n\nChapters below.\nSources: none",
      thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/x/default.jpg", width: 120 }, { url: "https://i.ytimg.com/vi/x/maxresdefault.jpg", width: 1280 }] },
    },
    microformat: { playerMicroformatRenderer: { publishDate: "2024-05-01T03:00:00-07:00" } },
  };
  return `<!DOCTYPE html><html><head><script>var ytcfg = {"a": "}"};</script></head><body><div id="player"></div>` +
    `<script nonce="x">var ytInitialPlayerResponse = ${JSON.stringify(player)};var meta = document.createElement('meta');</script>` +
    `<script>var ytInitialData = {"contents": {}};</script></body></html>`;
}

const english = { baseUrl: `https://www.youtube.com/api/timedtext?v=${id}&lang=en&fmt=srv3`, languageCode: "en", name: { simpleText: "English" } };
const recognized = { baseUrl: `https://www.youtube.com/api/timedtext?v=${id}&lang=en&kind=asr`, languageCode: "en", kind: "asr", name: { runs: [{ text: "English (auto-generated)" }] } };
const german = { baseUrl: `https://www.youtube.com/api/timedtext?v=${id}&lang=de`, languageCode: "de", name: { simpleText: "German" } };

/** Captions as YouTube's `json3` sends them: events of segments, with newlines and music cues. */
const json3 = JSON.stringify({
  wireMagic: "pb3",
  events: [
    { tStartMs: 0, dDurationMs: 2000, id: 1, wpWinPosId: 1, wsWinStyleId: 1 },
    { tStartMs: 0, dDurationMs: 4000, segs: [{ utf8: "[Music]" }] },
    { tStartMs: 4000, dDurationMs: 3000, segs: [{ utf8: "The moon pulls on" }, { utf8: "\n" }, { utf8: "the oceans." }] },
    { tStartMs: 7200, dDurationMs: 3000, segs: [{ utf8: "So the water bulges &amp; rises." }] },
    { tStartMs: 15000, dDurationMs: 3000, segs: [{ utf8: "On the far side, a second bulge forms." }] },
    { tStartMs: 18000, dDurationMs: 1000, segs: [{ utf8: "\n" }] },
  ],
});

function fetcher(routes: Record<string, (url: URL) => Partial<FetchResult> | Error>, seen: string[] = []): Fetcher {
  return {
    async fetch(url: URL) {
      seen.push(url.toString());
      const route = Object.entries(routes).find(([prefix]) => url.toString().startsWith(prefix));
      if (!route) throw new Error(`Unexpected request: ${url}`);
      const answer = route[1](url);
      if (answer instanceof Error) throw answer;
      return { body: "", url: url.toString(), status: 200, headers: { "content-type": "text/html" }, mimeType: "text/html", ...answer };
    },
  };
}

describe("YouTube videos", () => {
  it("recognizes video links of every kind, and only videos", () => {
    for (const link of [
      `https://www.youtube.com/watch?v=${id}&t=42s`, `https://m.youtube.com/watch?v=${id}`, `https://youtu.be/${id}?si=abc`,
      `https://www.youtube.com/shorts/${id}`, `https://www.youtube.com/live/${id}`, `https://www.youtube-nocookie.com/embed/${id}`,
    ]) expect(youtubeVideoId(new URL(link)), link).toBe(id);
    for (const link of ["https://www.youtube.com/@channel", "https://www.youtube.com/watch?v=short", `https://notyoutube.com/watch?v=${id}`, "https://youtu.be/"]) {
      expect(youtubeVideoId(new URL(link)), link).toBeNull();
    }
  });

  it("reads the player data past scripts with braces in strings", () => {
    const details = videoDetails(watchPage([english]), id);
    expect(details).toMatchObject({ title: "How tides work, explained", author: "Ocean Channel", seconds: 754, thumbnail: "https://i.ytimg.com/vi/x/maxresdefault.jpg", publishedAt: "2024-05-01T03:00:00-07:00" });
    expect(details?.tracks).toEqual([{ baseUrl: english.baseUrl, languageCode: "en", name: "English" }]);
    expect(videoDetails(watchPage([english]), "aaaaaaaaaaa"), "the page is of another video").toBeNull();
  });

  it("prefers people's captions in the reader's language, then in the language spoken", () => {
    const tracks = [german, recognized, english].map((track) => ({ ...track, name: undefined, kind: (track as { kind?: string }).kind }));
    expect(chooseTrack(tracks, ["de-DE"])?.languageCode).toBe("de");
    expect(chooseTrack(tracks, ["fr"])).toBe(tracks[2]);
    expect(chooseTrack([tracks[0], tracks[1]], [])).toBe(tracks[1]);
    expect(chooseTrack([tracks[0]], [])).toBe(tracks[0]);
    expect(chooseTrack([], ["en"])).toBeNull();
  });

  it("reads captions as JSON and as XML, without music cues or entities", () => {
    expect(parseCaptions(json3).map((cue) => cue.text)).toEqual([
      "The moon pulls on the oceans.", "So the water bulges & rises.", "On the far side, a second bulge forms.",
    ]);
    const xml = `<?xml version="1.0" encoding="utf-8" ?><transcript><text start="1.5" dur="2.1">It&amp;#39;s high tide</text><text start="4" dur="1">[Applause]</text></transcript>`;
    expect(parseCaptions(xml)).toEqual([{ start: 1500, end: 3600, text: "It's high tide" }]);
    const srv3 = `<timedtext format="3"><body><p t="2000" d="1500"><s>low</s><s t="300"> water</s></p></body></timedtext>`;
    expect(parseCaptions(srv3)).toEqual([{ start: 2000, end: 3500, text: "low water" }]);
  });

  it("starts a paragraph after a sentence and a pause, at long pauses, and before it grows too long", () => {
    expect(transcriptParagraphs(parseCaptions(json3))).toEqual([
      { start: 4, text: "The moon pulls on the oceans. So the water bulges & rises." },
      { start: 15, text: "On the far side, a second bulge forms." },
    ]);
    const unpunctuated = Array.from({ length: 60 }, (_, index) => ({ start: index * 2000, end: index * 2000 + 1900, text: "words without any punctuation at all" }));
    const paragraphs = transcriptParagraphs(unpunctuated);
    expect(paragraphs.length).toBeGreaterThan(1);
    expect(Math.max(...paragraphs.map((paragraph) => paragraph.text.length))).toBeLessThan(1000);
  });

  it("puts each timestamp link outside its paragraph, so it is neither read aloud nor highlighted", () => {
    const details = videoDetails(watchPage([english]), id)!;
    const html = videoHtml(details, [{ start: 83, text: "Tides <rise>." }], details.tracks[0]);
    expect(html).toContain(`<div class="transcript-time"><a href="https://www.youtube.com/watch?v=${id}&amp;t=83s">1:23</a></div>\n<p>Tides &lt;rise&gt;.</p>`);
    expect(html).toContain("Watch on YouTube (12:34)");
    expect(html.match(/<p>/g)).toHaveLength(1);
  });

  it("saves a video as its transcript, with the video's details", async () => {
    const seen: string[] = [];
    const extractor = new Extractor({
      fetcher: fetcher({
        "https://www.youtube.com/watch": () => ({ body: watchPage([german, english, recognized]) }),
        "https://www.youtube.com/api/timedtext": () => ({ body: json3, mimeType: "application/json" }),
      }, seen),
    });
    const content = await extractor.fetchContent(`https://youtu.be/${id}?t=10`);
    expect(content).toMatchObject({
      title: "How tides work, explained", url: `https://www.youtube.com/watch?v=${id}`, language: "en", authors: ["Ocean Channel"],
      date: "2024-05-01T03:00:00-07:00", image: "https://i.ytimg.com/vi/x/maxresdefault.jpg", isNotParsed: false, status: 200,
      summary: "The moon pulls on the oceans. So the water bulges & rises.",
      video: { id, seconds: 754, transcript: true },
    });
    expect(content.html).toContain(`href="https://www.youtube.com/watch?v=${id}&amp;t=15s">0:15</a>`);
    const captions = new URL(seen[1]);
    expect(captions.searchParams.get("lang")).toBe("en");
    expect(captions.searchParams.get("kind"), "people's English captions, not recognized speech").toBeNull();
    expect(captions.searchParams.get("fmt")).toBe("json3");
  });

  it("chooses captions in the reader's language when the video has them", async () => {
    const seen: string[] = [];
    const extractor = new Extractor({
      fetcher: fetcher({
        "https://www.youtube.com/watch": () => ({ body: watchPage([english, german]) }),
        "https://www.youtube.com/api/timedtext": () => ({ body: json3 }),
      }, seen),
    });
    const content = await extractor.fetchContent(`https://www.youtube.com/watch?v=${id}`, undefined, undefined, { languages: ["de"] });
    expect(new URL(seen[1]).searchParams.get("lang")).toBe("de");
    expect(content.language).toBe("de");
  });

  it("says so when a video has no captions, with its description", async () => {
    const extractor = new Extractor({ fetcher: fetcher({ "https://www.youtube.com/watch": () => ({ body: watchPage([]) }) }) });
    const content = await extractor.fetchContent(`https://www.youtube.com/watch?v=${id}`);
    expect(content.isNotParsed).toBe(false);
    expect(content.video).toEqual({ id, seconds: 754, transcript: false });
    expect(content.html).toContain("This video has no captions");
    expect(content.html).toContain("<p>Chapters below.<br>Sources: none</p>");
  });

  it("keeps the video when YouTube sends empty captions", async () => {
    const extractor = new Extractor({
      fetcher: fetcher({
        "https://www.youtube.com/watch": () => ({ body: watchPage([english]) }),
        "https://www.youtube.com/api/timedtext": () => ({ body: "" }),
      }),
    });
    const content = await extractor.fetchContent(`https://www.youtube.com/watch?v=${id}`);
    expect(content.html).toContain("YouTube didn’t send this video’s captions");
    expect(content.video?.transcript).toBe(false);
  });

  it("names the video from oEmbed when YouTube hides the page from the server", async () => {
    const extractor = new Extractor({
      fetcher: fetcher({
        "https://www.youtube.com/watch": () => ({ body: watchPage([], "LOGIN_REQUIRED").replace(/"videoDetails":\{[^]*?\},"microformat"/, '"microformat"') }),
        "https://www.youtube.com/oembed": (url) => {
          expect(url.searchParams.get("url")).toBe(`https://www.youtube.com/watch?v=${id}`);
          return { body: JSON.stringify({ title: "How tides work, explained", author_name: "Ocean Channel", thumbnail_url: "https://i.ytimg.com/vi/x/hqdefault.jpg", type: "video" }), mimeType: "application/json" };
        },
      }),
    });
    const content = await extractor.fetchContent(`https://www.youtube.com/watch?v=${id}`);
    expect(content).toMatchObject({ title: "How tides work, explained", authors: ["Ocean Channel"], image: "https://i.ytimg.com/vi/x/hqdefault.jpg", video: { id, seconds: null, transcript: false } });
    expect(content.html).toContain("Save it with the browser companion");
  });

  it("uses the player data and captions the browser companion sends, without asking YouTube", async () => {
    const seen: string[] = [];
    const supplied = `${watchPage([english])}<script type="application/json" id="wallaby-youtube-captions">${JSON.stringify({ languageCode: "en", kind: "asr", body: json3 }).replace(/</g, "\\u003c")}</script>`;
    expect(suppliedCaptions(supplied)?.track).toMatchObject({ languageCode: "en", kind: "asr" });
    const content = await new Extractor({ fetcher: fetcher({}, seen) }).fetchContent(`https://www.youtube.com/watch?v=${id}`, supplied);
    expect(seen).toEqual([]);
    expect(content.video).toEqual({ id, seconds: 754, transcript: true });
    expect(content.html).toContain("speech recognition");
    expect(content.html).toContain("<p>On the far side, a second bulge forms.</p>");
  });

  it("reads the page like any other when it has neither player data nor oEmbed details", async () => {
    const extractor = new Extractor({
      fetcher: fetcher({
        "https://www.youtube.com/watch": () => ({ body: `<html><head><title>Gone</title></head><body><article><p>${"This video isn't available anymore. ".repeat(20)}</p></article></body></html>` }),
        "https://www.youtube.com/oembed": () => ({ status: 404, body: "Not Found" }),
      }),
    });
    const content = await extractor.fetchContent(`https://www.youtube.com/watch?v=${id}`);
    expect(content.video).toBeUndefined();
    expect(content.html).toContain("isn't available anymore");
  });
});
