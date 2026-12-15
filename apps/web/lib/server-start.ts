import { log } from "@/lib/log";

/** The structured log line a production server writes once it starts. Node runtime only. */
export function announceServerStart(): void {
  if (process.env.NODE_ENV !== "production") return;
  log("info", "server.started", { pid: process.pid });
}
