// vs-13: the one confirm dialog (ADR 0003 reuses it; no second one). A native
// <dialog> opened with showModal(), so focus is trapped and Escape cancels;
// the safe answer has focus first. Where showModal is missing (jsdom), it
// falls back to the open attribute.
import { useEffect, useId, useRef, type ReactNode } from 'react';

interface Props {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ open, title, body, confirmLabel, cancelLabel, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      cancelRef.current?.focus();
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-b`}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      {open && (
        <>
          <h2 id={`${id}-t`}>{title}</h2>
          <p id={`${id}-b`}>{body}</p>
          <div className="acts">
            <button className="btn go" type="button" onClick={onConfirm}>
              {confirmLabel}
            </button>
            <button className="btn" type="button" ref={cancelRef} onClick={onCancel}>
              {cancelLabel}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
