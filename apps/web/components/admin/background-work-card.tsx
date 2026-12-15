import { Activity } from "lucide-react";

import type { BackgroundWorkReport } from "@/lib/background-work";

/** "3 min", "2 h", "4 d": how long ago, for the administrator. */
function age(from: Date, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - from.getTime()) / 1_000));
  if (seconds < 90) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`;
}

const timestamp = (date: Date) => date.toISOString().slice(0, 16).replace("T", " ");

/** The worker's state and the latest failures of background work, for the administrator. */
export function BackgroundWorkCard({ report }: { report: BackgroundWorkReport }) {
  const { now, heartbeat } = report;
  const silent = !heartbeat || now.getTime() - heartbeat.at.getTime() > 2 * 60_000;
  return (
    <section className="portability-card background-work-card" aria-labelledby="background-work-heading">
      <div className="portability-title"><Activity size={20} /><div><h2 id="background-work-heading">Background work</h2><p>Imports, Studio items, feeds, newsletters, and briefings, run by the worker (npm run import:worker). Failed counts cover the last 7 days.</p></div></div>
      <dl className="admin-providers">
        <dt>Worker</dt>
        <dd>{heartbeat ? `${silent ? "Silent: last heartbeat" : "Running: heartbeat"} ${age(heartbeat.at, now)} ago (${heartbeat.host}, version ${heartbeat.version}, up ${age(heartbeat.startedAt, now)})` : "No heartbeat recorded; is the worker running?"}</dd>
        <dt>Oldest queued</dt>
        <dd>{report.oldestQueuedAt ? `${age(report.oldestQueuedAt, now)} (${timestamp(report.oldestQueuedAt)} UTC)` : "Nothing is waiting"}</dd>
      </dl>
      <div className="usage-table-wrap" tabIndex={0} role="region" aria-label="Background work by kind">
        <table className="usage-table">
          <thead><tr><th scope="col">Kind</th><th scope="col">Queued</th><th scope="col">Running</th><th scope="col">Failed</th></tr></thead>
          <tbody>
            {report.counts.map((row) => (
              <tr key={row.kind}>
                <th scope="row">{row.label}{row.note ? <small className="muted"> ({row.note})</small> : null}</th>
                <td>{row.queued.toLocaleString("en")}</td>
                <td>{row.note ? "—" : row.running.toLocaleString("en")}</td>
                <td>{row.failed.toLocaleString("en")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Recent failures</h3>
      {report.failures.length ? (
        <ul className="background-failures">
          {report.failures.map((failure) => (
            <li key={`${failure.kind}-${failure.id}`}>
              <span><strong>{failure.label}</strong> · {failure.username} · <time dateTime={failure.at.toISOString()}>{timestamp(failure.at)} UTC</time></span>
              <span className="background-failure-error">{failure.error}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No failures in the last 7 days.</p>}
    </section>
  );
}
