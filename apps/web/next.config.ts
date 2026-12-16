import path from "node:path";

import type { NextConfig } from "next";
import { PHASE_PRODUCTION_SERVER } from "next/constants";

import { contentSecurityPolicy } from "./lib/content-security-policy";
import { validateProductionEnvironment } from "./lib/production-config";
import { log } from "./lib/log";

const workspaceRoot = path.join(import.meta.dirname, "..", "..");

const securityHeaders = [
  { key: "Permissions-Policy", value: "browsing-topics=(), camera=(), geolocation=(), microphone=(), payment=(), usb=()" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
];

export default function nextConfig(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_SERVER) {
    const { warnings } = validateProductionEnvironment();
    for (const warning of warnings) log("warn", "configuration.warning", { message: warning });
  }

  return {
    output: "standalone",
    deploymentId: process.env.DEPLOYMENT_VERSION?.trim() || undefined,
    poweredByHeader: false,
    reactStrictMode: true,
    // Wallaby makes its own thumbnails (/media/<id>?w=) and never uses next/image; turning the
    // optimizer off makes /_next/image a 404 instead of an endpoint that fetches and decodes images.
    images: { unoptimized: true },
    experimental: {
      serverActions: {
        bodySizeLimit: "20mb",
      },
    },
    transpilePackages: ["@wallaby/extractor", "@wallaby/shared"],
    // PDF.js loads its worker module at run time, the IMAP and mail parsers load charset tables
    // the same way, and jieba reads its WASM file from beside its module; bundling breaks those
    // imports, so Node loads these packages itself.
    serverExternalPackages: ["pdfjs-dist", "imapflow", "mailparser", "jieba-wasm"],
    // Dependencies and the shared packages live at the workspace root, two levels up.
    turbopack: { root: workspaceRoot },
    outputFileTracingRoot: workspaceRoot,
    // The voice model is served from public/, which the image copies whole; the server only checks
    // that it exists, so tracing it would ship it twice.
    outputFileTracingExcludes: { "/*": ["public/tts/**"] },
    outputFileTracingIncludes: {
      "/*": [
        "../../packages/extractor-site-config/configs/**/*.txt",
        "../../node_modules/@fontsource/unifont/files/unifont-latin-400-normal.woff2",
        "../../node_modules/jieba-wasm/pkg/nodejs/jieba_rs_wasm_bg.wasm",
      ],
    },
    async headers() {
      return [
        { source: "/:path*", headers: securityHeaders },
        // Pages receive a per-request nonce policy from the proxy; these routes bypass it.
        ...["/api/:path*", "/feed/:path*", "/media/:path*", "/_next/:path*", "/sw.js", "/manifest.webmanifest", "/:icon(icon.*|icon-.*|apple-icon.png)"]
          .map((source) => ({ source, headers: [{ key: "Content-Security-Policy", value: contentSecurityPolicy() }] })),
        { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
        { source: "/auth/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
        { source: "/feed/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
      ];
    },
  };
}
