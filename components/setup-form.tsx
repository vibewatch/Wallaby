"use client";

import { useActionState } from "react";

import { completeFirstRunSetup } from "@/lib/actions";

export function SetupForm() {
  const [state, action, pending] = useActionState(completeFirstRunSetup, {});
  return (
    <form action={action} className="signin-form">
      <label>
        <span>Setup code</span>
        <input name="code" type="text" autoComplete="one-time-code" required autoFocus maxLength={100} spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" />
      </label>
      <label>
        <span>Administrator username</span>
        <input name="username" type="text" autoComplete="username" required minLength={3} maxLength={50} defaultValue={state.username ?? "admin"} key={state.username} />
      </label>
      <label>
        <span>Email (optional, for password reset)</span>
        <input name="email" type="email" autoComplete="email" maxLength={320} defaultValue={state.email} key={state.email} />
      </label>
      <label>
        <span>Password (16 characters or more)</span>
        <input name="password" type="password" autoComplete="new-password" required minLength={16} maxLength={200} />
      </label>
      <label>
        <span>Confirm password</span>
        <input name="confirmPassword" type="password" autoComplete="new-password" required minLength={16} maxLength={200} />
      </label>
      {state.error ? <p className="form-error" role="alert">{state.error}</p> : null}
      <button className="primary-button full-button" disabled={pending}>{pending ? "Creating…" : "Create administrator"}</button>
    </form>
  );
}
