import { ChartNoAxesColumn } from "lucide-react";

import { featureLabels, type AiFeature } from "@/lib/billing/plans";
import type { AiTokenDay, UsageReport } from "@/lib/usage-report";

const percent = (value: number | null) => (value === null ? "—" : `${Math.round(value * 100)}%`);
const weekLabel = (week: string) => new Date(`${week}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });

/** The administrator's weekly product metrics, totals across every reader who allows them. */
export function UsageCard({ report, tokens }: { report: UsageReport; tokens: AiTokenDay[] }) {
  const recorded = report.weeks.some((week) => week.listeningMinutes || week.saves || week.completionRate !== null || week.briefingOpenRate !== null || week.upgrades);
  return (
    <section className="portability-card usage-card" aria-labelledby="usage-heading">
      <div className="portability-title"><ChartNoAxesColumn size={20} /><div><h2 id="usage-heading">Usage</h2><p>Weekly totals across readers who allow usage metrics, recorded on this server only. Weeks start on Monday (UTC); the last row is this week so far.</p></div></div>
      {recorded ? (
        <div className="usage-table-wrap" tabIndex={0} role="region" aria-label="Weekly usage">
          <table className="usage-table">
            <thead><tr><th scope="col">Week of</th><th scope="col">Listening (min)</th><th scope="col">Listened to the end</th><th scope="col">Saves</th><th scope="col">Opened or heard within 7 days</th><th scope="col">Briefings opened</th><th scope="col">Upgrades</th></tr></thead>
            <tbody>
              {report.weeks.map((week) => (
                <tr key={week.week}>
                  <th scope="row">{weekLabel(week.week)}</th>
                  <td>{week.listeningMinutes.toLocaleString("en")}</td>
                  <td>{percent(week.completionRate)}</td>
                  <td>{week.saves.toLocaleString("en")}</td>
                  <td>{percent(week.savesUsedRate)}</td>
                  <td>{percent(week.briefingOpenRate)}</td>
                  <td>{week.upgrades.toLocaleString("en")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted">No usage has been recorded yet.</p>}
      <h3>Last Studio feature before upgrading</h3>
      {report.upgradeFeatures.length ? (
        <ul className="usage-upgrades">
          {report.upgradeFeatures.map(({ feature, upgrades }) => <li key={feature ?? "none"}><span>{feature ? featureLabels[feature as AiFeature] ?? feature : "None used"}</span><strong>{upgrades}</strong></li>)}
        </ul>
      ) : <p className="muted">No upgrades in these weeks.</p>}
      <h3>AI tokens by day</h3>
      {tokens.length ? (
        <div className="usage-table-wrap" tabIndex={0} role="region" aria-label="AI tokens by day and feature">
          <table className="usage-table">
            <thead><tr><th scope="col">Day (UTC)</th><th scope="col">Feature</th><th scope="col">Calls</th><th scope="col">Input tokens</th><th scope="col">Output tokens</th><th scope="col">Credits</th></tr></thead>
            <tbody>
              {tokens.map((row) => (
                <tr key={`${row.day}-${row.feature}`}>
                  <th scope="row">{weekLabel(row.day)}</th>
                  <td className="usage-feature">{featureLabels[row.feature as AiFeature] ?? row.feature}</td>
                  <td>{row.calls.toLocaleString("en")}</td>
                  <td>{row.inputTokens.toLocaleString("en")}</td>
                  <td>{row.outputTokens.toLocaleString("en")}</td>
                  <td>{row.credits.toLocaleString("en")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted">No AI calls were charged in the last 14 days.</p>}
      <p className="rule-help">“Listened to the end” counts articles heard to the last paragraph, of articles listened to each day. Saves count from the week they were saved, so the latest week fills in over the following seven days. Briefings opened is readers who opened their daily briefing, of readers who received one. AI tokens are every reader’s charged calls (including readers who don’t share usage metrics), as the provider counted them, for the last 14 days. See docs/operations/metrics.md for what is recorded.</p>
    </section>
  );
}
