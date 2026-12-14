import { Check, Coins, Sparkles } from "lucide-react";
import type { Metadata } from "next";

import { requireUser } from "@/lib/auth-user";
import { studioContext } from "@/lib/ai/studio-view";
import { stripeConfiguration } from "@/lib/billing/stripe";
import { featureCredits, featureLabels, planIds, plans, translationCreditUnit } from "@/lib/billing/plans";
import { openBillingPortal, startCheckout } from "@/lib/studio-actions";

export const metadata: Metadata = { title: "Plans" };

const checkoutMessages: Record<string, string> = {
  success: "Thank you — your plan is active. It can take a few seconds to appear here.",
  cancelled: "Checkout was cancelled; nothing was charged.",
};

export default async function PlansPage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const user = await requireUser();
  const { checkout } = await searchParams;
  const { state, access } = await studioContext(user.id);
  const stripe = stripeConfiguration();
  const usedShare = state.plan.monthlyCredits ? Math.min(100, Math.round(state.creditsUsed / state.plan.monthlyCredits * 100)) : 0;
  const unavailable = Object.entries(access).filter(([, value]) => !value.available).map(([feature]) => featureLabels[feature as keyof typeof featureLabels]);

  return (
    <div className="settings-page plans-page">
      <header className="settings-header">
        <p className="eyebrow">Wallaby Studio</p>
        <h1>Plans</h1>
        <p>Wallaby stays free for saving and reading. Studio adds an assistant that works only from what you saved: summaries, questions with citations about an article, a notebook, or your whole library, parallel translations, notebooks, natural-voice listening, audio overviews, daily briefings, and illustrations. Listening itself (the queue, resume, sleep timer, offline and background playback), PDF upload, RSS feeds, and newsletters stay free.</p>
      </header>
      {checkout && checkoutMessages[checkout] ? <p className={checkout === "success" ? "saved-notice" : "snapshot-notice"} role="status">{checkoutMessages[checkout]}</p> : null}

      <section className="plan-current" aria-label="Your plan">
        <div>
          <small>Your plan</small>
          <strong>{state.plan.name}</strong>
          {state.source === "admin" && state.plan.id !== "free" ? <span>Granted by your administrator</span> : null}
          {state.source === "stripe" && state.status === "past_due" ? <span className="plan-warning">Your last payment failed. Update your card to keep Studio.</span> : null}
          {state.cancelAtPeriodEnd ? <span>Ends {state.periodEnd.toLocaleDateString("en", { dateStyle: "long" })}</span> : null}
          {state.storedPlan.id !== state.plan.id ? <span className="plan-warning">Your {state.storedPlan.name} plan is not active ({state.status}).</span> : null}
        </div>
        {state.plan.monthlyCredits ? (
          <div className="plan-credits">
            <small>Credits this period</small>
            <strong>{state.creditsLeft.toLocaleString("en")} left</strong>
            <div className="credit-meter" role="meter" aria-valuemin={0} aria-valuemax={state.plan.monthlyCredits} aria-valuenow={state.creditsUsed} aria-label="Credits used"><span style={{ width: `${usedShare}%` }} /></div>
            <span>{state.creditsUsed.toLocaleString("en")} of {state.plan.monthlyCredits.toLocaleString("en")} used · renews {state.periodEnd.toLocaleDateString("en", { dateStyle: "medium" })}</span>
          </div>
        ) : null}
        {stripe && state.stripeCustomerId ? (
          <form action={openBillingPortal}><button className="secondary-button">Manage billing</button></form>
        ) : null}
      </section>

      <ul className="plan-grid">
        {planIds.map((id) => {
          const plan = plans[id];
          const current = plan.id === state.plan.id;
          const purchasable = Boolean(stripe?.prices[id as "plus" | "pro"]);
          return (
            <li key={id} className={`plan-card ${current ? "current" : ""} ${id === "plus" ? "featured" : ""}`}>
              <h2>{plan.id !== "free" ? <Sparkles size={16} /> : null}{plan.name}</h2>
              <p className="plan-tagline">{plan.tagline}</p>
              <p className="plan-price"><strong>${plan.priceUsd}</strong><span>{plan.priceUsd ? "/ month" : "forever"}</span></p>
              {plan.monthlyCredits ? <p className="plan-allowance">{plan.monthlyCredits.toLocaleString("en")} credits a month</p> : null}
              <ul>{plan.highlights.map((line) => <li key={line}><Check size={14} /> {line}</li>)}</ul>
              {current ? <p className="plan-state">Your plan</p>
                : id === "free" ? null
                : state.source === "stripe" && state.plan.id !== "free" ? <form action={openBillingPortal}><button className="secondary-button">Switch in billing</button></form>
                : purchasable ? <form action={startCheckout}><input type="hidden" name="plan" value={id} /><button className="primary-button">Choose {plan.name}</button></form>
                : <p className="plan-state">Ask your administrator</p>}
            </li>
          );
        })}
      </ul>

      <section className="settings-section plan-costs">
        <div className="settings-label"><Coins size={18} /><div><h2>What things cost</h2><p>Credits reset each period and do not roll over. Something that fails is not charged.</p></div></div>
        <table>
          <tbody>
            <tr><td>Ask a question about an article or a notebook</td><td>{featureCredits.ask} credits</td></tr>
            <tr><td>Ask a question across your library</td><td>{featureCredits.library_ask} credits</td></tr>
            <tr><td>Summary of an article</td><td>{featureCredits.summary} credits, then free to reopen</td></tr>
            <tr><td>Briefing, study guide, FAQ, timeline, or mind map</td><td>{featureCredits.studio} credits</td></tr>
            <tr><td>Parallel translation of an article</td><td>{featureCredits.translation} credits per {translationCreditUnit.toLocaleString("en")} characters, then free to reopen</td></tr>
            <tr><td>Natural voice (English)</td><td>Free with your plan: it runs on your device</td></tr>
            <tr><td>Audio overview</td><td>{featureCredits.audio_overview} credits</td></tr>
            <tr><td>Daily briefing</td><td>{featureCredits.briefing} credits an episode</td></tr>
            <tr><td>Illustration</td><td>{featureCredits.illustration} credits</td></tr>
          </tbody>
        </table>
      </section>
      {unavailable.length ? <p className="muted">Not set up on this instance yet: {unavailable.join(", ")}.</p> : null}
      <p className="muted">Your articles are sent to the AI provider only when you use a Studio feature, only for that request, and are not used to train models. The natural voice, and the voices of audio overviews, run on your own device.</p>
    </div>
  );
}
