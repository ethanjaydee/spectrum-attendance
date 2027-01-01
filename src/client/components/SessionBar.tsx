import type { SessionStatus } from "../../shared/types";
import { IconAlert, IconRefresh, IconTrash } from "./Icons";
import LatticeLoader from "./reactbits/LatticeLoader";
import styles from "../styles.module.css";

interface SessionBarProps {
  status: SessionStatus;
  needsAttention: boolean;
  busy: boolean;
  error: string | null;
  onVerify: () => Promise<void>;
  onClear: () => Promise<void>;
}

export function SessionBar({
  status,
  needsAttention,
  busy,
  error,
  onVerify,
  onClear
}: SessionBarProps) {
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
          {status.autoRefreshReady && (
            <span
              className={`${styles.quietTag} ${styles.tagAccent}`}
              title="Auto-refreshes expired MoodleSession cookies"
            >
              Auto-refresh
            </span>
          )}
          <span className={`${styles.statusChip} ${chipClass}`}>{chipLabel}</span>
        </div>
      </div>

      <p className={styles.helperText}>
        {status.valid
          ? status.autoRefreshReady
            ? "Connected to SPeCTRUM. Auto-refresh is active."
            : "Connected to SPeCTRUM. Disconnect and sign in once to enable auto-refresh."
          : "Session expired. Disconnect and sign in again to resume checks."}
      </p>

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
            aria-label="Disconnect SPeCTRUM session"
          >
            <IconTrash size={16} />
            <span>Disconnect</span>
          </button>
        </div>
      )}

      {busy && (
        <div className={styles.loaderInlineBox} role="status">
          <LatticeLoader
            status="working"
            pattern="pulse"
            label="Checking SPeCTRUM session"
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
