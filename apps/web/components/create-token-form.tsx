"use client";

import { useActionState } from "react";

import { createApiToken } from "@/lib/actions";

export function CreateTokenForm() {
  const [state, action, pending] = useActionState(createApiToken, {});
  return (
    <div className="token-creator">
      <form action={action}>
        <input name="name" required placeholder="Mobile reader" aria-label="Token name" />
        <select name="scope" defaultValue="write" aria-label="Token access">
          <option value="write">Read and write</option>
          <option value="read">Read only</option>
        </select>
        <select name="expiresInDays" defaultValue="never" aria-label="Token expiry">
          <option value="never">Never expires</option>
          <option value="30">Expires in 30 days</option>
          <option value="90">Expires in 90 days</option>
          <option value="365">Expires in 1 year</option>
        </select>
        <button className="primary-button" disabled={pending}>{pending ? "Creating…" : "Create token"}</button>
      </form>
      {state.error ? <p className="form-error">{state.error}</p> : null}
      {state.token ? <div className="token-secret"><strong>Copy this token now. It will not be shown again.</strong><code>{state.token}</code>
        {state.connectQr ? <figure className="token-qr">
          {/* eslint-disable-next-line @next/next/no-img-element -- an inline data URL, not an optimizable asset */}
          <img src={state.connectQr} alt="QR code that connects the Wallaby app on your phone with this token" width={200} height={200} />
          <figcaption>Using the Android or iOS app? Scan this with your phone&apos;s camera to connect in one step.</figcaption>
        </figure> : null}
      </div> : null}
    </div>
  );
}
