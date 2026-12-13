/** The structured log line a production server writes once it starts. Node runtime only. */
export function announceServerStart(): void {
  if (process.env.NODE_ENV !== "production") return;
  console.info(JSON.stringify({
    level: "info",
    event: "server.started",
    service: "wallaby",
    version: "0.1.0",
    pid: process.pid,
    timestamp: new Date().toISOString(),
  }));
}
