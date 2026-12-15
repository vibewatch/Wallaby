import { context, propagation, trace, type Span, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler, TracerProvider } from "@opentelemetry/sdk-trace";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";

import { describeError, serviceVersion } from "./log";

/**
 * Traces, sent with OTLP over HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` (or
 * `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) is set; otherwise nothing is recorded and spans cost
 * nothing. Next.js makes a span for each request (continuing the caller's `traceparent`); the
 * worker makes one per job. `OTEL_TRACES_SAMPLER_ARG` (0 to 1, default 1) samples new traces.
 * Returns how to flush and stop, or null when tracing is off.
 */
export function startTracing(serviceName: string): (() => Promise<void>) | null {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() && !process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim()) return null;
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] }));
  const ratio = Number(process.env.OTEL_TRACES_SAMPLER_ARG ?? "1");
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME?.trim() || serviceName, [ATTR_SERVICE_VERSION]: serviceVersion() }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 1) }),
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  });
  trace.setGlobalTracerProvider(provider);
  return () => provider.shutdown();
}

const tracer = () => trace.getTracer("wallaby");

/**
 * Runs `work` in a span named `name` with `attributes` (ids and counts only, as in the log): a
 * thrown error marks the span failed and is rethrown.
 */
export async function inSpan<T>(name: string, attributes: Record<string, string | number | boolean | undefined>, work: (span: Span) => Promise<T>): Promise<T> {
  return tracer().startActiveSpan(name, async (span) => {
    for (const [key, value] of Object.entries(attributes)) if (value !== undefined) span.setAttribute(key, value);
    try {
      return await work(span);
    } catch (error) {
      const described = describeError(error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: `${described.name}: ${described.message}` });
      throw error;
    } finally {
      span.end();
    }
  });
}
