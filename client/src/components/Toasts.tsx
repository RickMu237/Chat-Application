import type { Toast } from '../lib/types';

export function ToastStack({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast ${t.kind} ${t.onClick ? 'clickable' : ''}`}
          onClick={() => {
            t.onClick?.();
            onDismiss(t.id);
          }}
        >
          <span className="t-icon">{t.kind === 'success' ? '✅' : t.kind === 'error' ? '⚠️' : '💬'}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="t-title">{t.title}</div>
            {t.body && <div className="t-body">{t.body}</div>}
          </div>
          <button
            className="t-close"
            aria-label="Dismiss notification"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss(t.id);
            }}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
