import { useState, type FormEvent } from "react";
import type { NotifyCheckResponse, WebhookStatus } from "../../shared/types";
import { IconAlert, IconCheck, IconTrash } from "./Icons";
import LatticeLoader from "./reactbits/LatticeLoader";
import styles from "../styles.module.css";

interface WebhookPanelProps {
  status: WebhookStatus;
  busy: boolean;
  error: string | null;
  notice: string | null;
  lastSummary: NotifyCheckResponse | null;
  onSave: (webhookUrl: string) => Promise<boolean>;
  onTest: () => Promise<void>;
  onClear: () => Promise<void>;
  onCheckNotify: () => Promise<void>;
}

export function WebhookPanel({
  status,
  busy,
  error,
  notice,
  lastSummary,
  onSave,
  onTest,
  onClear,
  onCheckNotify
}: WebhookPanelProps) {
  const [input, setInput] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;
    const saved = await onSave(trimmed);
    if (saved) setInput("");
  }

  return (
    <section className={styles.panel} aria-labelledby="webhook-heading">
      <div className={styles.rowBetween}>
        <h2 id="webhook-heading" className={styles.panelTitle}>
          Discord alerts
        </h2>
        <span className={styles.statusInline}>
          <span className={`${styles.dot} ${status.configured ? styles.dotPositive : styles.dotMuted}`} />
          <span className={styles.monoMeta}>{status.configured ? "Connected" : "Off"}</span>
        </span>
      </div>

      <p className={styles.helperText}>
        Sends alerts for open or password-protected sessions, auto-recorded confirmations, and cookie expiry.
      </p>

      {status.maskedUrl && (
        <div className={styles.courseUrl}>{status.maskedUrl}</div>
      )}

      <form onSubmit={handleSubmit} className={styles.stackForm}>
        <label htmlFor="discord-webhook-input" className={styles.fieldLabel}>
          Discord webhook URL
        </label>
        <input
          id="discord-webhook-input"
          type="password"
          autoComplete="off"
          placeholder="https://discord.com/api/webhooks/..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy}
          className={styles.input}
        />
        <div className={styles.buttonGroup}>
          <button
            type="submit"
            disabled={busy || !input.trim()}
            className={styles.buttonSecondary}
          >
            Save webhook
          </button>
          {status.configured && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onTest()}
                className={styles.buttonSecondary}
              >
                Test
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onClear()}
                className={styles.buttonSmall}
                aria-label="Remove Discord webhook URL"
              >
                <IconTrash size={16} />
                <span>Clear</span>
              </button>
            </>
          )}
        </div>
      </form>

      {status.configured && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void onCheckNotify()}
          className={styles.buttonPrimary}
        >
          {busy ? "Checking" : "Check and notify now"}
        </button>
      )}

      {busy && (
        <div className={styles.loaderInlineBox} role="status">
          <LatticeLoader
            status="working"
            pattern="pulse"
            label="Talking to Discord"
            color="#1D3B6E"
            cellSize={5}
            gap={2}
          />
        </div>
      )}

      {error && (
        <p role="alert" className={styles.errorBanner}>
          <IconAlert size={16} className={styles.inlineIcon} />
          <span>{error}</span>
        </p>
      )}

      {notice && (
        <p role="status" className={styles.successBanner}>
          <IconCheck size={16} className={styles.inlineIcon} />
          <span>{notice}</span>
        </p>
      )}

      {lastSummary && (
        <p className={styles.metaText}>
          Checked {lastSummary.checkedCourses} courses · {lastSummary.openSessionsFound} open · {lastSummary.alertsSent} new alerts sent
          {lastSummary.autoSubmitted > 0 ? ` · ${lastSummary.autoSubmitted} auto-recorded` : ""}
          {lastSummary.expiredAlertSent ? " · expiry alert sent" : ""}
        </p>
      )}
    </section>
  );
}
