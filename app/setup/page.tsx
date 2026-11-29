import { BookOpenText, Terminal } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { SetupForm } from "@/components/setup-form";
import { needsSetup } from "@/lib/setup";

export const metadata: Metadata = { title: "Set up Wallaby" };

export default async function SetupPage() {
  // Once an administrator exists this page offers nothing, so it cannot be used to claim an instance.
  if (!await needsSetup()) redirect("/auth/signin");
  return (
    <main className="signin-page" id="main-content">
      <section className="signin-story" aria-label="About Wallaby">
        <div className="brand-mark light-mark"><BookOpenText size={22} strokeWidth={1.8} /></div>
        <p className="eyebrow light-eyebrow">Day one</p>
        <h1>Make it<br />yours.</h1>
        <p className="signin-intro">Create the administrator for this instance, then invite readers from Administration.</p>
      </section>
      <section className="signin-panel">
        <div className="signin-box">
          <p className="eyebrow">First-run setup</p>
          <h2>Create the administrator</h2>
          <p className="muted"><Terminal size={14} aria-hidden /> Wallaby printed a one-time setup code to its server log when it started. Look for <code>setup.code_issued</code>, for example with <code>docker compose logs wallaby</code>.</p>
          <SetupForm />
        </div>
        <p className="privacy-note">One-time code · Expires in 24 hours · Only the server log shows it</p>
      </section>
    </main>
  );
}
