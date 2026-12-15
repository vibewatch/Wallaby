
import { Extractor, onBrowserProxyRefusal } from "@wallaby/extractor";
import { log } from "@/lib/log";
import { browserProxyRefusals } from "@/lib/metrics";
import { loadSiteConfigDirectory } from "@wallaby/extractor/node";
import { workspacePath } from "@/lib/workspace-path";

let instance: Extractor | undefined;

/**
 * Resolves the fetch-fallback flags from the environment. Bot profiles and
 * browser rendering are opt-in; enabling `WALLABY_BROWSER_RENDER` implies
 * bot-profile rotation, since headless rendering is the last resort after the
 * profile chain. The Internet Archive fallback is on unless
 * `WALLABY_ARCHIVE_FALLBACK` turns it off: it only runs once the site has
 * refused or no longer has a page, and sends the archive nothing but the
 * page's address.
 */
export function resolveFetchFallbackFlags(env: Record<string, string | undefined> = process.env): { botProfiles: boolean; browserRender: boolean; archiveFallback: boolean } {
  const setting = (name: string) => env[name]?.trim().toLowerCase();
  const enabled = (name: string) => ["1", "true", "yes", "on"].includes(setting(name) ?? "");
  const browserRender = enabled("WALLABY_BROWSER_RENDER");
  return {
    browserRender,
    botProfiles: browserRender || enabled("WALLABY_BOT_PROFILES"),
    archiveFallback: !["0", "false", "no", "off"].includes(setting("WALLABY_ARCHIVE_FALLBACK") ?? ""),
  };
}

export function getExtractor(): Extractor {
  if (!instance) {
    // A page whose rendering reached for an address that isn't public: blocked, and worth seeing.
    onBrowserProxyRefusal((host) => {
      browserProxyRefusals.inc();
      log("warn", "extractor.browser_refused", { host: host.slice(0, 253) });
    });
    const directory = workspacePath("packages", "extractor-site-config", "configs");
    instance = new Extractor({
      siteConfigs: loadSiteConfigDirectory(directory),
      ...resolveFetchFallbackFlags(),
    });
  }
  return instance;
}
