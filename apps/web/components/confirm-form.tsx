"use client";

import { useId, useRef, useState } from "react";

type Props = {
  action: (formData: FormData) => void | Promise<void>;
  confirm: string;
  /** The confirming button's text; "Confirm delete" unless the action is not a deletion. */
  confirmLabel?: string;
  confirmWhen?: { field: string; value: string };
  children: React.ReactNode;
  className?: string;
  id?: string;
  busy?: boolean;
};

/**
 * Asks inline before irreversible actions, including cached-image deletion. Without
 * JavaScript the confirmation is skipped rather than the action being blocked,
 * so the form keeps working.
 */
export function ConfirmForm({ action, confirm, confirmLabel = "Confirm delete", confirmWhen, children, className, id, busy }: Props) {
  const [confirming, setConfirming] = useState(false);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();

  return (
    <form
      action={action}
      className={className}
      id={id}
      aria-busy={busy || undefined}
      onChange={() => setConfirming(false)}
      onSubmit={(event) => {
        const needsConfirmation = !confirmWhen || new FormData(event.currentTarget).get(confirmWhen.field) === confirmWhen.value;
        const confirmed = confirming && event.nativeEvent instanceof SubmitEvent && event.nativeEvent.submitter === confirmButton.current;
        if (!needsConfirmation || confirmed) {
          setConfirming(false);
          return;
        }
        event.preventDefault();
        setConfirming(true);
      }}
    >
      {children}
      {confirming ? <div className="inline-confirmation" role="group" aria-labelledby={descriptionId}>
        <p id={descriptionId} role="alert">{confirm}</p>
        <div>
          <button type="button" onClick={() => setConfirming(false)}>Cancel</button>
          <button type="submit" ref={confirmButton}>{confirmLabel}</button>
        </div>
      </div> : null}
    </form>
  );
}
