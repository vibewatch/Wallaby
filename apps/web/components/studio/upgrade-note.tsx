import { Sparkles } from "lucide-react";
import Link from "@/components/link";

export type FeatureAccess = { included: boolean; available: boolean; planName: string };

/** Why a Studio feature is not usable, and what to do about it; null when it is. */
export function UpgradeNote({ access, feature }: { access: FeatureAccess; feature: string }) {
  if (!access.available) return <p className="studio-note">{feature} {feature.endsWith("s") ? "are" : "is"} not set up on this instance yet.</p>;
  if (!access.included) return (
    <p className="studio-note studio-upsell"><Sparkles size={14} /> <span>{feature} {feature.endsWith("s") ? "come" : "comes"} with Wallaby {access.planName}. <Link href="/entries/plans">See plans</Link></span></p>
  );
  return null;
}
