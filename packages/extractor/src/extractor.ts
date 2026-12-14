import { ConfigBuilder, mergeSiteConfig } from "./site-config";
import { createDom } from "./dom";
import { ContentExtractor, type ContentExtractorOptions } from "./content-extractor";
import { HttpFetcher } from "./fetcher";
import { evaluateLoginExpression } from "./login-expression";
import { extractPdf } from "./pdf";
import type { Content, ContentTypeAction, ExtractedContent, ExtractionPreferences, FetchRequestOptions, FetchResult, ExtractorLogger, ExtractorOptions, HeadersRecord, SiteCredential } from "./types";
import { SiteConfig } from "./types";
import { normalizeUrl } from "./url";
import { chooseTrack, oembedDetails, oembedUrl, parseCaptions, suppliedCaptions, trackJsonUrl, transcriptParagraphs, videoDetails, videoHtml, watchUrl, youtubeVideoId, type TranscriptParagraph } from "./youtube";

/** Skips YouTube's cookie consent page, which would stand in for the video's. */
const youtubeConsent = ["SOCS=CAI", "CONSENT=YES+1"];

const defaultContentTypeActions: Record<string, ContentTypeAction> = {
  "application/zip": { action: "link", name: "ZIP" },
  "application/pdf": { action: "link", name: "PDF" },
  image: { action: "link", name: "Image" },
  audio: { action: "link", name: "Audio" },
  video: { action: "link", name: "Video" },
  "text/plain": { action: "link", name: "Plain text" },
};

const defaults = {
  errorMessage: "Unable to retrieve a readable version of this article.",
  errorMessageTitle: "Content extraction failed",
  contentLinks: "preserve" as const,
  rewriteRelativeUrls: true,
  maxRedirects: 5,
  maxResponseBytes: 10 * 1024 * 1024,
  requestTimeoutMs: 15_000,
  userAgent: "Wallaby/0.1 (+https://github.com/vibewatch/Wallaby)",
  defaultReferer: "http://www.google.co.uk/url?sa=t&source=web&cd=1",
  userAgents: {} as Record<string, string>,
  rewriteUrl: {} as Record<string, Record<string, string>>,
  botProfiles: false,
  browserRender: false,
  archiveFallback: false,
  allowedUrls: [] as string[],
  blockedUrls: [] as string[],
  xssFilter: true,
  singlePage: true,
  multiPage: true,
  maxPages: 8,
  contentTypeActions: defaultContentTypeActions,
  fingerprints: {
    "<meta\\s+[^>]*content=[\"']blogger[\"']\\s+[^>]*name=[\"']generator[\"']": "fingerprint.blogspot.com",
    "<meta\\s+[^>]*name=[\"']generator[\"']\\s+[^>]*content=[\"']Blogger": "fingerprint.blogspot.com",
    "<meta\\s+[^>]*name=[\"']generator[\"']\\s+[^>]*content=[\"']WordPress": "fingerprint.wordpress.com",
    "<meta\\s+[^>]*property=[\"']al:ios:app_name[\"']\\s+[^>]*content=[\"']Medium": "fingerprint.medium.com",
    "<meta\\s+[^>]*data-rh=[\"']true[\"']\\s+[^>]*property=[\"']al:ios:app_name[\"']\\s+[^>]*content=[\"']Medium": "fingerprint.medium.com",
    "<script>[^<]*\\{[\"']de\\.ippen-digital\\.story\\.onlineId[\"']": "fingerprint.ippen.media",
    "<link\\s+[^>]*href=[\"']https://substackcdn\\.com/": "fingerprint.substack.com",
  },
};

export class Extractor {
  private readonly options: Omit<Required<ExtractorOptions>, "siteConfigs" | "fetcher" | "logger">;
  private readonly extractor: ContentExtractor;
  private readonly configBuilder: ConfigBuilder;
  private readonly fetcher;
  private readonly logger: ExtractorLogger;
  private prefetchedContent: string | null = null;
  private imgNoReferrer = true;

  constructor(options: ExtractorOptions = {}) {
    this.options = {
      ...defaults,
      ...options,
      contentTypeActions: normalizeContentTypeActions(options.contentTypeActions),
    };
    this.extractor = new ContentExtractor();
    this.configBuilder = new ConfigBuilder(options.siteConfigs);
    this.logger = options.logger ?? noOpLogger;
    this.fetcher =
      options.fetcher ??
      new HttpFetcher({
        maxRedirects: this.options.maxRedirects,
        maxResponseBytes: this.options.maxResponseBytes,
        requestTimeoutMs: this.options.requestTimeoutMs,
        userAgent: this.options.userAgent,
        defaultReferer: this.options.defaultReferer,
        rewriteUrl: this.options.rewriteUrl,
        userAgents: this.options.userAgents,
        botProfiles: this.options.botProfiles,
        browserRender: this.options.browserRender,
        archiveFallback: this.options.archiveFallback,
      });
  }

  reloadConfigFiles(sources: Record<string, string>): void {
    this.configBuilder.reload(sources);
  }

  setContentAsPrefetched(content: string): void {
    this.prefetchedContent = content;
  }

  toggleImgNoReferrer(toggle = false): void {
    this.imgNoReferrer = toggle;
  }

  async fetchContent(input: string | URL, prefetchedContent?: string, credential?: SiteCredential, preferences: ExtractionPreferences = {}): Promise<Content> {
    const requestedUrl = normalizeUrl(input);
    if (!this.isUrlAllowed(requestedUrl.toString())) {
      throw new Error(`Url "${requestedUrl.toString()}" is not allowed to be parsed.`);
    }
    this.logger.debug("extractor.fetch.start", { host: requestedUrl.hostname, prefetched: prefetchedContent !== undefined, authenticated: Boolean(credential) });
    let siteConfig = this.configBuilder.buildFromUrl(requestedUrl);
    const prefetched = prefetchedContent ?? (this.prefetchedContent === null ? null : this.takePrefetchedContent());
    const videoId = youtubeVideoId(requestedUrl);
    if (videoId) {
      const video = await this.fetchVideo(videoId, prefetched, preferences.languages ?? []);
      if (video) return video;
    }
    const cookies = new CookieJar();
    if (prefetched === null && credential) await this.login(requestedUrl, siteConfig, credential, cookies);
    let fetched = prefetched === null
      ? await this.fetchWithCookies(requestedUrl, siteConfig.http_header, cookies)
      : {
          body: prefetched,
          url: requestedUrl.toString(),
          status: 200,
          headers: { "content-type": "text/html" },
          mimeType: "text/html",
        };
    let effectiveUrl = normalizeUrl(fetched.url);

    if (
      prefetched === null &&
      credential &&
      siteConfig.requires_login &&
      this.extractor.hasXPathMatch(fetched.body, effectiveUrl, siteConfig.not_logged_in_xpath)
    ) {
      // The login resolves against the site the credential belongs to, never where the page redirected:
      // a relative login_uri on another host would receive the reader's username and password.
      await this.login(requestedUrl, siteConfig, credential, cookies);
      fetched = await this.fetchWithCookies(effectiveUrl, siteConfig.http_header, cookies);
      effectiveUrl = normalizeUrl(fetched.url);
    }

    const mimeAction = this.mimeAction(fetched.mimeType);
    if (mimeAction?.action === "exclude") {
      this.logger.warn("extractor.fetch.mime.excluded", { host: effectiveUrl.hostname, mimeType: fetched.mimeType, status: fetched.status });
      throw new Error(`The URL "${effectiveUrl.toString()}" is blocked by its MIME action.`);
    }
    if (mimeAction && fetched.mimeType?.startsWith("image/")) {
      this.logger.info("extractor.fetch.mime", { host: effectiveUrl.hostname, mimeType: fetched.mimeType, status: fetched.status });
      const escaped = escapeAttribute(effectiveUrl.toString());
      const name = escapeAttribute(mimeAction.name);
      return this.mimeContent(fetched, mimeAction.name, `<a href="${escaped}"><img src="${escaped}" alt="${name}" referrerpolicy="no-referrer"></a>`);
    }
    if (mimeAction && fetched.mimeType === "text/plain") {
      this.logger.info("extractor.fetch.mime", { host: effectiveUrl.hostname, mimeType: fetched.mimeType, status: fetched.status });
      return this.mimeContent(fetched, mimeAction.name, `<pre>${escapeHtml(fetched.body)}</pre>`);
    }
    if (mimeAction && fetched.mimeType === "application/pdf") {
      const escaped = escapeAttribute(effectiveUrl.toString());
      if (fetched.bytes) {
        try {
          const pdf = await extractPdf(fetched.bytes);
          return {
            title: pdf.title ?? mimeAction.name,
            html: pdf.html || downloadLink(escaped, mimeAction.name),
            url: effectiveUrl.toString(),
            summary: pdf.summary,
            language: null,
            date: pdf.date,
            authors: pdf.authors,
            image: null,
            isNativeAd: false,
            nextPageUrl: null,
            status: fetched.status,
            headers: fetched.headers,
            mimeType: fetched.mimeType,
            isNotParsed: !pdf.html,
          };
        } catch {
          this.logger.warn("extractor.pdf.extract.failed", { host: effectiveUrl.hostname, status: fetched.status });
          // Invalid or encrypted PDFs remain available through the safe source link.
        }
      }
      return this.mimeContent(fetched, mimeAction.name, downloadLink(escaped, mimeAction.name));
    }
    if (mimeAction) {
      this.logger.info("extractor.fetch.mime", { host: effectiveUrl.hostname, mimeType: fetched.mimeType, status: fetched.status });
      const escaped = escapeAttribute(effectiveUrl.toString());
      return this.mimeContent(fetched, mimeAction.name, downloadLink(escaped, mimeAction.name));
    }
    if (fetched.mimeType && !fetched.mimeType.includes("html") && !fetched.mimeType.includes("xml")) {
      this.logger.info("extractor.fetch.mime", { host: effectiveUrl.hostname, mimeType: fetched.mimeType, status: fetched.status });
      const escaped = escapeAttribute(effectiveUrl.toString());
      return this.mimeContent(fetched, "Download", `<a href="${escaped}">Download file</a>`);
    }

    let hasSiteRules = false;
    if (prefetched !== null) {
      siteConfig = new SiteConfig();
      siteConfig.body = ["//body"];
      // Saved HTML was already chosen by a reader or an earlier extraction; keep all of it.
      siteConfig.prune = false;
    } else if (siteConfig.autodetectOnFailure()) {
      const fingerprintHost = this.extractor.findHostUsingFingerprints(fetched.body, this.options.fingerprints);
      if (fingerprintHost) siteConfig = mergeSiteConfig(siteConfig, this.configBuilder.buildForHost(fingerprintHost));
      hasSiteRules = Boolean(fingerprintHost) || this.configBuilder.hasSiteConfig(effectiveUrl.hostname);
    }

    let extracted = this.extractor.process(fetched.body, effectiveUrl, siteConfig, this.extractorOptions());
    // A site's rules can go stale when it is redesigned: a strip rule that now removes the article, or a body
    // rule that now matches only an empty element. When they yield no article at all, generic detection
    // still might, as graby falls back when a body rule matches nothing. The site's title, date, and
    // authors are kept when found.
    if (hasSiteRules && isEmptyArticle(extracted)) {
      const generic = this.extractor.process(fetched.body, effectiveUrl, this.configBuilder.buildGeneric(), this.extractorOptions());
      if (!isEmptyArticle(generic)) {
        this.logger.info("extractor.site_config.empty", { host: effectiveUrl.hostname });
        extracted = { ...generic, title: extracted.title ?? generic.title, date: extracted.date ?? generic.date, authors: extracted.authors.length ? extracted.authors : generic.authors };
      }
    }
    if (prefetched === null && this.options.singlePage && extracted.singlePageUrl && normalizeUrl(extracted.singlePageUrl).toString() !== effectiveUrl.toString()) {
      const singleUrl = normalizeUrl(extracted.singlePageUrl);
      fetched = await this.fetchWithCookies(singleUrl, this.configBuilder.buildFromUrl(singleUrl).http_header, cookies);
      effectiveUrl = normalizeUrl(fetched.url);
      extracted = this.extractor.process(
        fetched.body,
        effectiveUrl,
        this.configBuilder.buildFromUrl(effectiveUrl),
        this.extractorOptions(),
      );
    }
    if (prefetched === null && this.options.multiPage && extracted.nextPageUrl) {
      extracted = await this.fetchRemainingPages(extracted, fetched.url, cookies);
    }
    const archive = "archive" in fetched ? fetched.archive : undefined;
    // A site that no longer answers cannot serve its own images either; the same capture usually holds them.
    if (archive?.reason === "unreachable" && extracted.isSuccess) {
      extracted = { ...extracted, html: archivedSiteImages(extracted.html, effectiveUrl, archive.url), image: extracted.image && archivedSiteUrl(extracted.image, effectiveUrl, archive.url) };
    }
    const content = {
      title: extracted.title ?? this.options.errorMessageTitle,
      html: extracted.isSuccess ? extracted.html : this.options.errorMessage,
      url: effectiveUrl.toString(),
      summary: extracted.summary,
      language: extracted.language ?? contentLanguageHeader(fetched.headers),
      date: extracted.date,
      authors: extracted.authors,
      image: extracted.image,
      isNativeAd: extracted.isNativeAd,
      nextPageUrl: extracted.nextPageUrl,
      status: fetched.status,
      headers: fetched.headers,
      mimeType: fetched.mimeType,
      isNotParsed: !extracted.isSuccess,
      ...(archive ? { archive } : {}),
    };
    this.logger.info("extractor.fetch.complete", { host: effectiveUrl.hostname, status: fetched.status, mimeType: fetched.mimeType, parsed: extracted.isSuccess });
    return content;
  }

  cleanupHtml(content: string, input: string | URL): string {
    return this.extractor.cleanupHtml(content, normalizeUrl(input), this.extractorOptions());
  }

  private takePrefetchedContent(): string {
    const content = this.prefetchedContent ?? "";
    this.prefetchedContent = null;
    return content;
  }

  private extractorOptions(): ContentExtractorOptions {
    return {
      contentLinks: this.options.contentLinks,
      rewriteRelativeUrls: this.options.rewriteRelativeUrls,
      imgNoReferrer: this.imgNoReferrer,
      xssFilter: this.options.xssFilter,
    };
  }

  private isUrlAllowed(url: string): boolean {
    const lower = url.toLowerCase();
    if (this.options.allowedUrls.length) {
      return this.options.allowedUrls.some((allow) => lower.includes(allow.toLowerCase()));
    }
    return !this.options.blockedUrls.some((block) => lower.includes(block.toLowerCase()));
  }

  private mimeAction(mimeType: string | null): ContentTypeAction | null {
    if (!mimeType) return null;
    const normalized = mimeType.toLowerCase();
    const type = normalized.split("/", 1)[0];
    return this.options.contentTypeActions[normalized] ?? this.options.contentTypeActions[type] ?? null;
  }

  private async fetchRemainingPages(first: ExtractedContent, firstUrl: string, cookies: CookieJar): Promise<ExtractedContent> {
    const visited = new Set([normalizeUrl(firstUrl).toString()]);
    const extraPages: string[] = [];
    let next = first.nextPageUrl;
    let count = 1;
    let interrupted = false;

    while (next) {
      if (count >= this.options.maxPages) { interrupted = true; break; }
      const pageUrl = normalizeUrl(next);
      if (visited.has(pageUrl.toString())) { interrupted = true; break; }
      visited.add(pageUrl.toString());
      const config = this.configBuilder.buildFromUrl(pageUrl);
      let fetched: FetchResult;
      try {
        fetched = await this.fetchWithCookies(pageUrl, config.http_header, cookies);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        this.logger.warn("extractor.pagination.interrupted", { host: pageUrl.hostname, errorType: error.name });
        interrupted = true;
        break;
      }
      const effective = normalizeUrl(fetched.url);
      if (this.mimeAction(fetched.mimeType)) { interrupted = true; break; }
      const extracted = this.extractor.process(fetched.body, effective, config, this.extractorOptions());
      if (!extracted.isSuccess) { interrupted = true; break; }
      extraPages.push(extracted.html);
      next = extracted.nextPageUrl;
      count += 1;
    }

    // Mirror upstream: a broken walk discards collected extra pages and appends a notice to the first page.
    const pages = interrupted
      ? [first.html, '<p><em>This article appears to continue on subsequent pages which we could not extract.</em></p>']
      : [first.html, ...extraPages];

    return {
      ...first,
      html: pages.join('<hr class="wallaby-page-break">'),
      nextPageUrl: interrupted ? next : null,
      summary: first.summary,
      isSuccess: Boolean(first.html),
    };
  }

  private async fetchWithCookies(url: URL, headers: HeadersRecord, cookieJar: CookieJar, request: FetchRequestOptions = {}): Promise<FetchResult> {
    const fetched = await this.fetcher.fetch(url, headers, {
      ...request,
      cookies: cookieJar.getCookiesSync(url.toString()).map((cookie) => cookie.cookieString()),
      cookieJar,
    });
    for (const cookie of fetched.setCookies ?? []) cookieJar.setCookieSync(cookie, fetched.url, { ignoreError: true });
    return fetched;
  }

  private async login(url: URL, config: ReturnType<ConfigBuilder["buildFromUrl"]>, credential: SiteCredential, cookies: CookieJar): Promise<void> {
    if (
      !config.requires_login ||
      !config.login_uri ||
      !config.login_username_field ||
      !config.login_password_field
    ) return;

    this.logger.debug("extractor.login.start", { host: url.hostname, extraFieldCount: config.login_extra_fields.length });

    const body = new URLSearchParams({
      [config.login_username_field]: credential.username,
      [config.login_password_field]: credential.password,
    });
    for (const extra of config.login_extra_fields) {
      const separator = extra.indexOf("=");
      if (separator <= 0) continue;
      const name = extra.slice(0, separator).trim();
      let value = extra.slice(separator + 1);
      value = value.replaceAll("{username}", credential.username).replaceAll("{password}", credential.password);
      if (value.startsWith("@=")) {
        value = await evaluateLoginExpression(value.slice(2), {
          loginUri: config.login_uri,
          requestHtml: async (input) => {
            const target = normalizeUrl(new URL(input, url));
            const fetched = await this.fetchWithCookies(target, this.configBuilder.buildFromUrl(target).http_header, cookies);
            return fetched.body;
          },
        });
      }
      body.set(name, value);
    }
    const loginUrl = normalizeUrl(new URL(config.login_uri, url));
    const response = await this.fetchWithCookies(
      loginUrl,
      { ...config.http_header, "content-type": "application/x-www-form-urlencoded" },
      cookies,
      { method: "POST", body: body.toString() },
    );
    this.logger.info("extractor.login.complete", { host: url.hostname, status: response.status, cookieCount: cookies.getCookiesSync(loginUrl.toString()).length });
  }

  /**
   * A YouTube video as its transcript, with timestamp links, or its description when there is no
   * transcript. Null when the watch page has no player data for it (removed, private, or a consent
   * page), so the page is read like any other.
   */
  private async fetchVideo(id: string, prefetched: string | null, languages: string[]): Promise<Content | null> {
    const page = new URL(watchUrl(id));
    const headers = { "accept-language": "en-US,en;q=0.8" };
    let details = prefetched === null ? null : videoDetails(prefetched, id);
    let fetched: FetchResult | null = null;
    if (!details) {
      try {
        fetched = await this.fetcher.fetch(page, headers, { cookies: youtubeConsent });
        details = fetched.status < 400 ? videoDetails(fetched.body, id) : null;
      } catch (error) {
        this.logger.warn("extractor.youtube.page.failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    // YouTube often hides watch pages from servers behind a bot check; oEmbed still names the video.
    if (!details) {
      try {
        const oembed = await this.fetcher.fetch(oembedUrl(id), headers, {});
        details = oembed.status < 400 ? oembedDetails(oembed.body, id) : null;
      } catch (error) {
        this.logger.info("extractor.youtube.oembed.failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (!details) {
      this.logger.info("extractor.youtube.unreadable", { status: fetched?.status });
      return null;
    }
    const supplied = prefetched === null ? null : suppliedCaptions(prefetched);
    let track = supplied?.track ?? chooseTrack(details.tracks, languages);
    let paragraphs: TranscriptParagraph[] = [];
    if (supplied) {
      try {
        paragraphs = transcriptParagraphs(parseCaptions(supplied.body));
      } catch {
        this.logger.warn("extractor.youtube.captions.invalid", {});
      }
    }
    const captions = !paragraphs.length && track?.baseUrl ? trackJsonUrl(track) : null;
    // Only YouTube's own caption URLs are followed.
    if (captions && /(^|\.)youtube\.com$/.test(captions.hostname)) {
      if (supplied) track = chooseTrack(details.tracks, languages);
      try {
        const response = await this.fetcher.fetch(captions, headers, { cookies: youtubeConsent });
        if (response.status < 400) paragraphs = transcriptParagraphs(parseCaptions(response.body));
      } catch (error) {
        this.logger.warn("extractor.youtube.captions.failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    this.logger.info("extractor.youtube.complete", { tracks: details.tracks.length, paragraphs: paragraphs.length, recognized: track?.kind === "asr" });
    const summary = (paragraphs[0]?.text ?? details.description).replace(/\s+/g, " ").trim();
    return {
      title: details.title ?? "YouTube video",
      html: videoHtml(details, paragraphs, track),
      url: page.toString(),
      summary: summary.length > 300 ? `${summary.slice(0, 297).trimEnd()}…` : summary,
      language: paragraphs.length && track ? track.languageCode.split(/[-_]/)[0].toLowerCase() : null,
      date: details.publishedAt,
      authors: details.author ? [details.author] : [],
      image: details.thumbnail,
      isNativeAd: false,
      nextPageUrl: null,
      // The video was read, whatever the watch page answered.
      status: 200,
      headers: { "content-type": "text/html" },
      mimeType: "text/html",
      isNotParsed: false,
      video: { id, seconds: details.seconds, transcript: paragraphs.length > 0 },
    };
  }

  private mimeContent(
    fetched: { url: string; status: number; headers: Record<string, string>; mimeType: string | null },
    title: string,
    html: string,
  ): Content {
    return {
      title,
      html,
      url: fetched.url,
      summary: "",
      language: null,
      date: null,
      authors: [],
      image: fetched.mimeType?.startsWith("image/") ? fetched.url : null,
      isNativeAd: false,
      nextPageUrl: null,
      status: fetched.status,
      headers: fetched.headers,
      mimeType: fetched.mimeType,
      isNotParsed: false,
    };
  }
}

const noOpLogger: ExtractorLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

function contentLanguageHeader(headers: Record<string, string>): string | null {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "content-language" && value.trim()) return value.trim();
  }
  return null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character]!);
}

function escapeAttribute(value: string): string {
  return escapeHtml(value);
}

/** An image on the page's own site, as the archive captured it alongside the page; any other URL unchanged. */
function archivedSiteUrl(value: string, page: URL, snapshot: string): string {
  const stamp = /\/web\/(\d{14})id_\//.exec(snapshot)?.[1];
  const site = page.hostname.replace(/^www\./, "");
  if (!stamp || !URL.canParse(value)) return value;
  const host = new URL(value).hostname;
  return host === site || host.endsWith(`.${site}`) ? `https://web.archive.org/web/${stamp}im_/${value}` : value;
}

function archivedSiteImages(html: string, page: URL, snapshot: string): string {
  const document = createDom(`<body>${html}</body>`).window.document;
  for (const image of document.querySelectorAll("img[src]")) image.setAttribute("src", archivedSiteUrl(image.getAttribute("src")!, page, snapshot));
  for (const element of document.querySelectorAll("img[srcset], source[srcset]")) {
    const candidates = element.getAttribute("srcset")!.split(",").map((candidate) => {
      const [url, ...descriptor] = candidate.trim().split(/\s+/);
      return [archivedSiteUrl(url, page, snapshot), ...descriptor].join(" ");
    });
    element.setAttribute("srcset", candidates.join(", "));
  }
  return document.body.innerHTML;
}

/** No article: nothing was isolated, or only a heading-length fragment with no image or media. */
function isEmptyArticle(extracted: ExtractedContent): boolean {
  if (!extracted.isSuccess) return true;
  if (/<(?:img|picture|video|audio|iframe|object|embed|svg)\b/i.test(extracted.html)) return false;
  return extracted.html.replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim().length < 50;
}

function downloadLink(escapedUrl: string, name: string): string {
  return `<a href="${escapedUrl}">Download ${escapeHtml(name)}</a>`;
}

function normalizeContentTypeActions(overrides?: Record<string, ContentTypeAction>): Record<string, ContentTypeAction> {
  const normalized = { ...defaultContentTypeActions };
  for (const [mimeType, action] of Object.entries(overrides ?? {})) {
    const key = mimeType.trim().toLowerCase();
    if (key) normalized[key] = action;
  }
  return normalized;
}
import { CookieJar } from "jsdom";
