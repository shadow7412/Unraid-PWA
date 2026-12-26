import { X } from "lucide-react";

type Props = {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?:string;
  confirmDisabled?:boolean;
  cancelDefault?:boolean;
  destructive?:boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog({ open, title, message, confirmLabel="Confirm",confirmDisabled=false,cancelDefault=false,destructive=false,onConfirm, onCancel }: Props) {
  if (!open) {
    return null;
  }
  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`dialog dialog--closable${destructive?" confirm-dialog--destructive":""}`}>
        <button
          className="dialog-close-icon"
          type="button"
          onClick={onCancel}
          aria-label="Close confirmation dialog"
          title="Close"
        >
          <X size={16} />
        </button>
        <h3>{title}</h3>
        <p>{message}</p>
        <div className="actions">
          <button className="secondary" autoFocus={cancelDefault} onClick={onCancel}>
            Cancel
          </button>
          <button className={destructive?"danger-button":undefined} disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
