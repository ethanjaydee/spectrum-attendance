import { useState, type FormEvent } from "react";
import type { SessionStatus } from "../../shared/types";
import { IconAlert, IconRefresh, IconTrash } from "./Icons";
import LatticeLoader from "./reactbits/LatticeLoader";
import styles from "../styles.module.css";

interface SessionBarProps {
  status: SessionStatus;
  needsAttention: boolean;
  busy: boolean;
  error: string | null;
  onSave: (moodleSession: string) => Promise<boolean>;
  onVerify: () => Promise<void>;
  onClear: () => Promise<void>;
}

export function SessionBar({
  status,
  needsAttention,
  busy,
  error,
  onSave,
  onVerify,
  onClear
}: SessionBarProps) {
  const [input, setInput] = useState("");

  const chipLabel = !status.configured
    ? "NONE"
    : status.valid
      ? "READY"
      : "EXPIRED";

  const chipClass = !status.configured
    ? styles.statusChipMuted
    : status.valid
      ? styles.statusChipReady
      : styles.statusChipWarn;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;
    const saved = await onSave(trimmed);
    if (saved) {
      setInput("");
    }
  }

  return (
    <section
      className={`${styles.panel} ${needsAttention ? styles.panelAlert : ""}`}
      aria-labelledby="session-heading"
    >
      <div className={styles.rowBetween}>
        <h2 id="session-heading" className={styles.panelTitle}>
          Session
        </h2>
        <div className={styles.statusInline}>
          {status.mobileTokenConfigured && (
            <span className={`${styles.quietTag} ${styles.tagAccent}`} title="Auto-refreshes expired MoodleSession cookies">
              Mobile token
            </span>
          )}
          <span className={`${styles.statusChip} ${chipClass}`}>{chipLabel}</span>
        </div>
      </div>

      <p className={styles.helperText}>
        Open <code>spectrum.um.edu.my</code>, press <kbd className={styles.keycap}>F12</kbd> to
        copy <code>MoodleSession</code> from Application &rarr; Cookies.
      </p>

      <form onSubmit={handleSubmit} className={styles.stackForm}>
        <label htmlFor="moodle-session-input" className={styles.fieldLabel}>
          MoodleSession cookie
        </label>
        <input
          id="moodle-session-input"
          type="password"
          autoComplete="off"
          placeholder="Paste cookie value"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy}
          className={styles.input}
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className={styles.buttonPrimary}
        >
          {busy ? "Verifying" : "Save and verify"}
        </button>
        {status.configured && (
          <div className={styles.buttonPair}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onVerify()}
              className={styles.buttonSecondary}
            >
              <IconRefresh size={16} />
              <span>Check</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onClear()}
              className={styles.buttonSecondary}
              aria-label="Clear stored session cookie"
            >
              <IconTrash size={16} />
              <span>Clear</span>
            </button>
          </div>
        )}
      </form>

      {busy && (
        <div className={styles.loaderInlineBox} role="status">
          <LatticeLoader
            status="working"
            pattern="pulse"
            label="Verifying MoodleSession"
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
    </section>
  );
}
