import { useState } from "react";
import type { CourseUpdateItem } from "../../shared/types";
import { IconAlert, IconCheck, IconExternalLink, IconRefresh } from "./Icons";
import LatticeLoader from "./reactbits/LatticeLoader";
import styles from "../styles.module.css";

interface UpdatesPanelProps {
  updates: CourseUpdateItem[];
  baselineComplete: boolean;
  lastCheckedAt: string | null;
  busy: boolean;
  sessionReady: boolean;
  courseCount: number;
  error: string | null;
  notice: string | null;
  onCheck: () => Promise<void>;
}

type UpdateFilter = "all" | "file" | "announcement";

export function UpdatesPanel({
  updates,
  baselineComplete,
  lastCheckedAt,
  busy,
  sessionReady,
  courseCount,
  error,
  notice,
  onCheck
}: UpdatesPanelProps) {
  const [filter, setFilter] = useState<UpdateFilter>("all");

  const filtered = updates.filter((item) => filter === "all" || item.type === filter);

  return (
    <section className={styles.panel} aria-labelledby="updates-heading">
      <div className={styles.rowBetween}>
        <div>
          <h2 id="updates-heading" className={styles.panelTitle}>
            Course updates
          </h2>
          <p className={styles.helperText}>
            {lastCheckedAt
              ? `Last checked ${new Date(lastCheckedAt).toLocaleString()} · tracks new files, folders, and announcements (English & Malay).`
              : "Tracks new lecture slides, PDFs, folders, assignments, and lecturer announcements with Discord alerts."}
          </p>
        </div>
        <button
          type="button"
          disabled={busy || !sessionReady || courseCount === 0}
          onClick={() => void onCheck()}
          className={styles.buttonPrimary}
        >
          <IconRefresh size={16} className={busy ? styles.spinIcon : undefined} />
          <span>{busy ? "Checking" : "Check updates now"}</span>
        </button>
      </div>

      <div className={styles.buttonGroup} role="group" aria-label="Filter updates">
        {(["all", "file", "announcement"] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={filter === kind}
            onClick={() => setFilter(kind)}
            className={filter === kind ? styles.buttonSecondary : styles.buttonSmall}
          >
            {kind === "all" ? `All (${updates.length})` : kind === "file" ? "Files" : "Announcements"}
          </button>
        ))}
      </div>

      {busy && (
        <div className={styles.loaderInlineBox} role="status">
          <LatticeLoader
            status="working"
            pattern="orbit"
            label="Scanning courses for new files and announcements"
            color="#1D3B6E"
            cellSize={5}
            gap={2}
            showTimer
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

      {filtered.length === 0 ? (
        <div className={styles.emptyState}>
          <p className={styles.emptyTitle}>
            {baselineComplete ? "No updates matching this filter" : "No baseline captured yet"}
          </p>
          <p className={styles.metaText}>
            {baselineComplete
              ? "Click Check updates now to scan SPeCTRUM, or wait for the next hourly check."
              : "The first scan records existing materials as a baseline without spamming Discord."}
          </p>
        </div>
      ) : (
        <ul className={styles.taskList}>
          {filtered.map((item) => (
            <li key={`${item.id}-${item.detectedAt}`} className={styles.taskRow}>
              <div className={styles.taskMain}>
                <div className={styles.taskTitleRow}>
                  <span
                    className={`${styles.quietTag} ${
                      item.type === "announcement" ? styles.tagAccent : ""
                    }`}
                  >
                    {item.type === "file" ? "File" : "Announcement"}
                  </span>
                  <span className={styles.taskName}>{item.title}</span>
                </div>
                <div className={styles.taskMeta}>
                  <span>{item.courseName}</span>
                  <span>·</span>
                  <span>{new Date(item.detectedAt).toLocaleString()}</span>
                </div>
                {item.description && <p className={styles.metaText}>{item.description}</p>}
              </div>
              <div className={styles.taskActions}>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className={styles.buttonSecondary}
                >
                  <span>Open</span>
                  <IconExternalLink size={14} />
                </a>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
