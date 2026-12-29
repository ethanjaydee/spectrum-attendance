import type { AutoAttendConfig, AutoAttendRecord, NotifyCheckResponse } from "../../shared/types";
import { IconAlert, IconCheck } from "./Icons";
import LatticeLoader from "./reactbits/LatticeLoader";
import styles from "../styles.module.css";

interface AutoAttendPanelProps {
  config: AutoAttendConfig;
  busy: boolean;
  sessionReady: boolean;
  courseCount: number;
  error: string | null;
  notice: string | null;
  lastSummary: NotifyCheckResponse | null;
  onToggle: (enabled: boolean) => Promise<void>;
  onRunNow: () => Promise<void>;
}

function formatRecordBadge(record: AutoAttendRecord): { label: string; className: string } {
  if (record.status === "submitted") {
    return { label: "Recorded", className: styles.autoRunBadgeOk ?? "" };
  }
  if (record.status === "skipped_password") {
    return { label: "Password", className: styles.autoRunBadgeWarn ?? "" };
  }
  return { label: "Failed", className: styles.autoRunBadgeErr ?? "" };
}

export function AutoAttendPanel({
  config,
  busy,
  sessionReady,
  courseCount,
  error,
  notice,
  lastSummary,
  onToggle,
  onRunNow
}: AutoAttendPanelProps) {
  const recent = config.recentRuns.slice(0, 5);

  return (
    <section className={styles.panel} aria-labelledby="auto-attend-heading">
      <div className={styles.rowBetween}>
        <h2 id="auto-attend-heading" className={styles.panelTitle}>
          Auto-attendance
        </h2>
        <span className={styles.statusInline}>
          <span className={`${styles.dot} ${config.enabled ? styles.dotPositive : styles.dotMuted}`} />
          <span className={styles.monoMeta}>{config.enabled ? "On" : "Off"}</span>
        </span>
      </div>

      <p className={styles.helperText}>
        Automatically marks <strong>Present</strong> on open passwordless sessions during scheduled checks. Password-protected sessions are skipped and alerted on Discord if connected.
      </p>

      <div className={styles.buttonGroup}>
        <button
          type="button"
          aria-pressed={config.enabled}
          disabled={busy}
          onClick={() => void onToggle(!config.enabled)}
          className={styles.buttonSecondary}
        >
          {config.enabled ? "Turn off scheduled auto-attend" : "Enable scheduled auto-attend"}
        </button>
      </div>

      <button
        type="button"
        disabled={busy || !sessionReady || courseCount === 0}
        onClick={() => void onRunNow()}
        className={styles.buttonPrimary}
      >
        {busy ? "Running" : "Run auto-attend now"}
      </button>

      {busy && (
        <div className={styles.loaderInlineBox} role="status">
          <LatticeLoader
            status="working"
            pattern="pulse"
            label="Running auto-attendance"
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
          Checked {lastSummary.checkedCourses} courses · {lastSummary.autoSubmitted} recorded · {lastSummary.skippedPassword} password · {lastSummary.autoFailed} failed
        </p>
      )}

      {recent.length > 0 && (
        <div className={styles.autoRunSection}>
          <div className={styles.autoRunHeader}>
            <span className={styles.monoMeta}>RECENT RUNS</span>
            {config.lastRunAt && (
              <span className={styles.metaText}>
                {new Date(config.lastRunAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit"
                })}
              </span>
            )}
          </div>
          <ul className={styles.autoRunList}>
            {recent.map((record) => {
              const badge = formatRecordBadge(record);
              return (
                <li
                  key={`${record.attendanceUrl}#${record.sessionId}#${record.at}`}
                  className={styles.autoRunItem}
                >
                  <div className={styles.autoRunMeta}>
                    <span className={styles.autoRunCourse}>{record.courseName}</span>
                    <span className={styles.metaText}>{record.dateLabel}</span>
                  </div>
                  <span
                    className={`${styles.autoRunBadge} ${badge.className}`}
                    title={record.error ?? record.recordedStatus ?? record.description}
                  >
                    {badge.label}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
