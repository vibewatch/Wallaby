import { monitorEventLoopDelay } from "node:perf_hooks";

/**
 * Wallaby's metrics, in Prometheus's text format: counters and histograms kept in this process,
 * and gauges read when scraped (lib/metrics-collectors.ts). The web app serves them at
 * `/api/metrics` and the worker on `WALLABY_WORKER_METRICS_PORT`, both only with
 * `WALLABY_METRICS_TOKEN`. Labels are low-cardinality: route patterns, never ids or URLs.
 */

type Labels = Record<string, string>;
type Series<T> = Map<string, { labels: Labels; value: T }>;

const durationBuckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

function key(labels: Labels): string {
  return Object.keys(labels).sort().map((name) => `${name}=${labels[name]}`).join(",");
}

function escape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function labelText(labels: Labels, extra: Labels = {}): string {
  const all = { ...labels, ...extra };
  const names = Object.keys(all);
  return names.length ? `{${names.map((name) => `${name}="${escape(all[name])}"`).join(",")}}` : "";
}

function number(value: number): string {
  return Number.isFinite(value) ? String(value) : value > 0 ? "+Inf" : value < 0 ? "-Inf" : "NaN";
}

abstract class Metric<T> {
  protected readonly series: Series<T> = new Map();
  constructor(readonly name: string, readonly help: string, readonly type: "counter" | "gauge" | "histogram") {}
  abstract samples(): string[];
  render(): string {
    const samples = this.samples();
    return [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} ${this.type}`, ...samples].join("\n");
  }
  reset(): void { this.series.clear(); }
}

export class Counter extends Metric<number> {
  constructor(name: string, help: string) { super(name, help, "counter"); }
  inc(labels: Labels = {}, by = 1): void {
    if (!(by >= 0)) return;
    const id = key(labels);
    const entry = this.series.get(id);
    if (entry) entry.value += by;
    else this.series.set(id, { labels, value: by });
  }
  get(labels: Labels = {}): number { return this.series.get(key(labels))?.value ?? 0; }
  samples(): string[] { return [...this.series.values()].map(({ labels, value }) => `${this.name}${labelText(labels)} ${number(value)}`); }
}

export class Gauge extends Metric<number> {
  constructor(name: string, help: string) { super(name, help, "gauge"); }
  set(labels: Labels, value: number): void { this.series.set(key(labels), { labels, value }); }
  get(labels: Labels = {}): number | undefined { return this.series.get(key(labels))?.value; }
  samples(): string[] { return [...this.series.values()].map(({ labels, value }) => `${this.name}${labelText(labels)} ${number(value)}`); }
}

type HistogramValue = { counts: number[]; sum: number; count: number };

export class Histogram extends Metric<HistogramValue> {
  constructor(name: string, help: string, readonly buckets: number[] = durationBuckets) { super(name, help, "histogram"); }
  observe(labels: Labels, value: number): void {
    if (!Number.isFinite(value)) return;
    const id = key(labels);
    let entry = this.series.get(id);
    if (!entry) {
      entry = { labels, value: { counts: this.buckets.map(() => 0), sum: 0, count: 0 } };
      this.series.set(id, entry);
    }
    this.buckets.forEach((bound, index) => { if (value <= bound) entry.value.counts[index] += 1; });
    entry.value.sum += value;
    entry.value.count += 1;
  }
  samples(): string[] {
    return [...this.series.values()].flatMap(({ labels, value }) => [
      ...this.buckets.map((bound, index) => `${this.name}_bucket${labelText(labels, { le: number(bound) })} ${value.counts[index]}`),
      `${this.name}_bucket${labelText(labels, { le: "+Inf" })} ${value.count}`,
      `${this.name}_sum${labelText(labels)} ${number(value.sum)}`,
      `${this.name}_count${labelText(labels)} ${value.count}`,
    ]);
  }
}

type Collector = () => void | Promise<void>;

class Registry {
  private readonly metrics = new Map<string, Metric<unknown>>();
  private readonly collectors = new Map<string, Collector>();

  register<M extends { name: string }>(metric: M): M {
    const existing = this.metrics.get(metric.name);
    if (existing) return existing as unknown as M;
    this.metrics.set(metric.name, metric as unknown as Metric<unknown>);
    return metric;
  }

  /** Runs `collect` before each scrape, under `name` (registering again replaces it). */
  collect(name: string, collect: Collector): void { this.collectors.set(name, collect); }

  /** The text Prometheus reads. A collector that fails is reported, not fatal. */
  async render(): Promise<string> {
    for (const [name, collect] of this.collectors) {
      try {
        await collect();
        collectorFailed.set({ collector: name }, 0);
      } catch {
        collectorFailed.set({ collector: name }, 1);
      }
    }
    return `${[...this.metrics.values()].map((metric) => metric.render()).join("\n")}\n`;
  }

  /** For tests. */
  reset(): void { for (const metric of this.metrics.values()) metric.reset(); }
}

// One registry per process, however many copies of this module the bundler makes.
const globalKey = Symbol.for("wallaby.metrics");
const holder = globalThis as unknown as Record<symbol, Registry | undefined>;
export const registry: Registry = holder[globalKey] ??= new Registry();

export const counter = (name: string, help: string) => registry.register(new Counter(name, help));
export const gauge = (name: string, help: string) => registry.register(new Gauge(name, help));
export const histogram = (name: string, help: string, buckets?: number[]) => registry.register(new Histogram(name, help, buckets));

const collectorFailed = gauge("wallaby_metrics_collector_failed", "1 when the last scrape could not read this collector's values");

// Requests

export const httpRequests = counter("wallaby_http_requests_total", "API requests answered, by method, route pattern and status");
export const httpDuration = histogram("wallaby_http_request_duration_seconds", "Time to answer API requests, by method and route pattern");

// Work done in the background or for a request

export const jobsFinished = counter("wallaby_jobs_total", "Background jobs finished, by kind and outcome (succeeded, failed, retried)");
export const jobDuration = histogram("wallaby_job_duration_seconds", "Time background jobs took, by kind", [0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 900]);
export const aiCalls = counter("wallaby_ai_calls_total", "Calls to the AI provider, by feature and outcome");
export const aiTokens = counter("wallaby_ai_tokens_total", "Tokens the AI provider reported, by feature and direction (input, output)");
export const pageFetches = counter("wallaby_page_fetches_total", "Article pages fetched to save or refetch, by outcome");
export const browserProxyRefusals = counter("wallaby_browser_proxy_refusals_total", "Connections headless Chromium tried to non-public addresses, refused");
export const authFailures = counter("wallaby_auth_failures_total", "Rejected sign-ins and API tokens, by kind");

// The process

const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
eventLoopDelay.enable();
const started = Date.now();
const processGauge = gauge("wallaby_process", "This process: resident_memory_bytes, heap_used_bytes, uptime_seconds, event_loop_delay_p99_seconds");
const buildInfo = gauge("wallaby_build_info", "1, labelled with the running version and process role");

/** Adds the process's own gauges, labelled with its role (web or worker). */
export function collectProcess(role: string, version: string): void {
  registry.collect("process", () => {
    const memory = process.memoryUsage();
    processGauge.set({ role, measure: "resident_memory_bytes" }, memory.rss);
    processGauge.set({ role, measure: "heap_used_bytes" }, memory.heapUsed);
    processGauge.set({ role, measure: "uptime_seconds" }, (Date.now() - started) / 1000);
    processGauge.set({ role, measure: "event_loop_delay_p99_seconds" }, eventLoopDelay.percentile(99) / 1e9);
    eventLoopDelay.reset();
    buildInfo.set({ role, version }, 1);
  });
}

/** The API route patterns, to label requests without ids (kept equal to app/api by a test). */
export const apiRoutePatterns = [
  "/ai/artifacts", "/ai/artifacts/[id]", "/ai/artifacts/[id]/media", "/ai/artifacts/[id]/speech", "/ai/ask", "/ai/status",
  "/annotations", "/annotations/[id]", "/annotations/export.zip", "/auth/[...nextauth]", "/billing/webhook", "/books", "/books/passages",
  "/briefings/latest", "/entries", "/entries/[id]", "/entries/[id]/annotations", "/entries/[id]/annotations/export.md", "/entries/[id]/original",
  "/entries/[id]/paragraphs", "/entries/[id]/progress", "/entries/[id]/speech", "/entries/[id]/summary", "/feeds", "/feeds/[id]", "/feeds/opml",
  "/health/live", "/health/ready", "/listen-queue", "/listen-queue/[id]", "/listen-queue/bulk", "/me", "/metrics", "/preferences", "/review", "/review/[id]",
  "/speech-models/[model]/[...file]", "/tagging-rules", "/tagging-rules/[id]", "/tags", "/tags/[id]", "/tokens", "/usage",
];

/** `[id]` matches one segment, `[...file]` the rest of the path; everything else literally. */
function patternRegex(pattern: string): RegExp {
  const parts = pattern.split("/").map((part) => part.startsWith("[...") ? ".+" : part.startsWith("[") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^/api${parts.join("/")}/?$`);
}

const matchers = apiRoutePatterns
  // Static segments first, so `/listen-queue/bulk` isn't taken for `/listen-queue/[id]`.
  .map((pattern) => ({ pattern, dynamic: (pattern.match(/\[/g) ?? []).length, regex: patternRegex(pattern) }))
  .sort((a, b) => a.dynamic - b.dynamic);

/** The route pattern of an API path (`/api/entries/[id]`), or `other`. */
export function routePattern(pathname: string): string {
  const match = matchers.find(({ regex }) => regex.test(pathname));
  return match ? `/api${match.pattern}` : "other";
}
