"use client";

import { useActionState } from "react";

import { revokeFeedToken, rotateFeedToken, type FeedTokenState } from "@/lib/actions";

/**
 * Creates, rotates, and revokes the private feed token. Only the token's hash is stored, so its
 * feed addresses are shown once, right after it is created, like an API token.
 */
export function FeedTokenControls({ username, active }: { username: string; active: boolean }) {
  const [state, action, pending] = useActionState<FeedTokenState>(rotateFeedToken, {});
  const token = active ? state.token : undefined;
  const base = token ? `/feed/${encodeURIComponent(username)}/${token}` : "";
  return (
    <>
      {token ? <div className="token-secret">
        <strong>Copy this feed address now. It will not be shown again.</strong>
        <code className="feed-code">{base}/unread</code>
        <div className="feed-links"><a href={`${base}/unread`}>Unread Atom</a><a href={`${base}/starred`}>Starred Atom</a><a href={`${base}/archive`}>Archive Atom</a><a href={`${base}/all?format=rss`}>All RSS</a></div>
      </div> : active
        ? <p className="muted">A feed token is active. Its address was shown once, when it was created; rotate the token for a new address (the old one stops working).</p>
        : <p className="muted">No feed token has been created.</p>}
      <div className="inline-actions">
        <form action={action}><button className="secondary-button" disabled={pending}>{active ? "Rotate token" : "Create token"}</button></form>
        {active ? <form action={revokeFeedToken}><button className="text-danger">Revoke</button></form> : null}
      </div>
    </>
  );
}
